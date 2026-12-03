import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { readMaintenanceOwner, SecureMcpTunnelController } from "@sovereign/control-plane";
import { startMaintenanceGateway, type MaintenanceGateway } from "@sovereign/gateway/maintenance";
import { MaintenanceError, MaintenanceJournal, MaintenanceTransaction } from "@sovereign/update-core";
import type { UpgradeHostConfig } from "./upgrade-host-config.js";
import { MaintenanceConnectorOwner } from "./upgrade-host-connector-owner.js";
import { captureProcessIdentity } from "./upgrade-windows-process.mjs";

export interface UpgradeHostHandle {
  readonly transaction: MaintenanceTransaction;
  readonly gateway: MaintenanceGateway;
  close(): Promise<void>;
}
/**
 * A separate process owns its HTTP endpoint, journal lease and optional official connector.
 * Only the separately authenticated local worker can cross the handoff boundary.
 */
export async function startUpgradeHostService(directory: string, config: UpgradeHostConfig, ownerId: string): Promise<UpgradeHostHandle> {
  const processIdentity = process.platform === "win32" ? await captureProcessIdentity(process.pid) : null;
  if (process.platform === "win32" && processIdentity === null) throw new MaintenanceError("HOST_IDENTITY_UNAVAILABLE", "The independent host could not pin its own process identity.");
  const journal = await MaintenanceJournal.open(join(directory, "journal"), config.manifest, ownerId);
  const transaction = await MaintenanceTransaction.open(journal);
  let gateway: MaintenanceGateway | undefined;
  let connector: SecureMcpTunnelController | undefined;
  const connectorOwner = new MaintenanceConnectorOwner();
  let starting: Promise<unknown> | undefined;
  let closed = false;
  let ownershipBlocked = false;
  let operationQueue = Promise.resolve();
  function serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = operationQueue.then(() => {
      if (closed) throw new MaintenanceError("HOST_CLOSING", "The maintenance host is closing; retry after its fixed owner recovers.");
      return operation();
    }); operationQueue = result.then(() => undefined, () => undefined); return result;
  }
  const connectorState = () => {
    const state = connector?.state();
    return state === undefined ? { configured: false, phase: "disabled", localReady: false }
      : { configured: true, phase: state.phase, localReady: state.phase === "ready", ownershipBlocked };
  };
  const status = () => ({ ...transaction.status(config.manifest.transactionId), processId: process.pid, processStartedAt: processIdentity?.createdAt ?? null, processSessionId: processIdentity?.sessionId ?? null, connector: connectorState() });
  const connectAfterHandoff = (): void => {
    if (connector === undefined || gateway === undefined || starting !== undefined || closed) return;
    const state = transaction.status(config.manifest.transactionId);
    // A prepared process never reads, steals or connects the desktop's active tunnel.
    if (state.externalRouteOwner !== "maintenance") return;
    const ownedConnector = connector, endpoint = gateway.endpoint;
    starting = (async () => {
      const profile = dirname(dirname(dirname(directory)));
      const expected = resolve(profile, "maintenance", "transactions", config.manifest.transactionId);
      const sameDirectory = process.platform === "win32" ? expected.toLowerCase() === resolve(directory).toLowerCase() : expected === resolve(directory);
      const owner = await readMaintenanceOwner(profile);
      ownershipBlocked = !sameDirectory || owner.kind !== "held" || owner.owner.transactionId !== config.manifest.transactionId ||
        owner.owner.manifestSha256 !== journal.digest;
      if (ownershipBlocked) return;
      await ownedConnector.start({ gatewayEndpoint: endpoint, gatewayBearerToken: config.bearerToken });
    })().catch(() => undefined).finally(() => { starting = undefined; });
  };
  try {
    if (config.connector !== null) {
      await mkdir(join(directory, "connector"), { recursive: true, mode: 0o700 });
      connector = new SecureMcpTunnelController({ healthUrlFile: join(directory, "connector", "health-url.txt"),
        configuredExecutablePath: config.connector.executablePath, attemptInstanceId: transaction.hostInstanceId,
        spawnConnector: connectorOwner.spawnConnector, terminateConnector: connectorOwner.terminateConnector });
      connector.configure(config.connector);
      connector.setAutoReconnect(true);
    }
    gateway = await startMaintenanceGateway({
      transactionId: config.manifest.transactionId,
      bearerToken: config.bearerToken, workerBearerToken: config.workerBearerToken, port: config.port,
      service: {
        status(transactionId) { transaction.status(transactionId); return status(); },
        request(action, input) {
          return serialized(async () => { const result = await transaction.request(action, input); return { ...result, status: status() }; });
        },
        releaseConnection(input) {
          return serialized(async () => {
            const command = transaction.validateConnectionRelease(input);
            if (!command.duplicate) {
              await starting?.catch(() => undefined);
              // Stop the owned connector before durably permitting the main runtime to resume it.
              await connector?.stop();
              connectorOwner.assertStopped();
            }
            await transaction.releaseConnection(input); return status();
          });
        },
        recoverConnection(input) {
          return serialized(async () => {
            transaction.validateConnectionRecovery(input);
            await transaction.recoverConnection(input);
            connectAfterHandoff(); return status();
          });
        },
        recordProgress(input) {
          return serialized(async () => {
            await transaction.recordProgress(input);
            connectAfterHandoff(); return status();
          });
        },
      },
    });
    // Keep the host identity receipt fixed; authenticated HTTP supplies live status.
    const temporary = join(directory, "ready." + process.pid + ".tmp");
    await writeFile(temporary, JSON.stringify({ schemaVersion: "scr.upgrade-host-ready/v1", processId: process.pid, processIdentity,
      hostInstanceId: transaction.hostInstanceId, transactionId: config.manifest.transactionId, endpoint: gateway.endpoint,
      workerEndpoint: gateway.workerEndpoint }, null, 2) + "\n", { mode: 0o600 });
    await rename(temporary, join(directory, "ready.json"));
    connectAfterHandoff();
    return { transaction, gateway, async close() {
      if (closed) return; closed = true;
      await operationQueue;
      await starting?.catch(() => undefined);
      await connector?.stop();
      await gateway?.close();
      await transaction.close();
    } };
  } catch (error) {
    closed = true; await connector?.stop().catch(() => undefined); await gateway?.close().catch(() => undefined);
    await transaction.close(); throw error;
  }
}
