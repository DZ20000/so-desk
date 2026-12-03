import { createHash, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { MaintenanceError, maintenanceLocalPath, maintenanceRecord, parseMaintenanceManifest, type MaintenanceManifest } from "@sovereign/update-core";

export interface UpgradeHostConnector {
  readonly executablePath: string; readonly trustedExecutableSha256: string;
  readonly tunnelId: string; readonly runtimeApiKey: string; readonly controlPlaneProxyUrl: string | null;
}
export interface UpgradeHostConfig {
  readonly schemaVersion: "scr.upgrade-host-config/v1";
  readonly manifest: MaintenanceManifest;
  readonly bearerToken: string; readonly workerBearerToken: string;
  readonly port: number; readonly connector: UpgradeHostConnector | null;
}
function samePath(a: string, b: string): boolean {
  return process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
}
function secret(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(value)) throw new MaintenanceError("INVALID_INPUT", "Maintenance credentials must be canonical 256-bit base64url.");
  return value;
}
function connector(value: unknown): UpgradeHostConnector | null {
  if (value === null) return null;
  const v = maintenanceRecord(value, ["executablePath", "trustedExecutableSha256", "tunnelId", "runtimeApiKey", "controlPlaneProxyUrl"], "Connector configuration");
  if (typeof v.executablePath !== "string" || typeof v.trustedExecutableSha256 !== "string" || !/^[a-f0-9]{64}$/u.test(v.trustedExecutableSha256) ||
      typeof v.tunnelId !== "string" || !/^tunnel_[a-f0-9]{32}$/u.test(v.tunnelId) ||
      typeof v.runtimeApiKey !== "string" || v.runtimeApiKey.length < 16 || v.runtimeApiKey.length > 4096 || /[\r\n\0]/u.test(v.runtimeApiKey) ||
      (v.controlPlaneProxyUrl !== null && typeof v.controlPlaneProxyUrl !== "string")) {
    throw new MaintenanceError("INVALID_INPUT", "Fixed maintenance connector configuration is invalid.");
  }
  return { executablePath: maintenanceLocalPath(v.executablePath), trustedExecutableSha256: v.trustedExecutableSha256, tunnelId: v.tunnelId,
    runtimeApiKey: v.runtimeApiKey, controlPlaneProxyUrl: v.controlPlaneProxyUrl };
}
export function parseUpgradeHostConfig(value: unknown, ownerId: string): UpgradeHostConfig {
  const v = maintenanceRecord(value, ["schemaVersion", "manifest", "bearerToken", "workerBearerToken", "port", "connector"], "Upgrade host configuration");
  if (v.schemaVersion !== "scr.upgrade-host-config/v1" || !Number.isSafeInteger(v.port) || (v.port as number) < 0 || (v.port as number) > 65535) {
    throw new MaintenanceError("INVALID_INPUT", "Upgrade host schema or port is invalid.");
  }
  const manifest = parseMaintenanceManifest(v.manifest);
  if (manifest.ownerId !== ownerId) throw new MaintenanceError("OWNER_MISMATCH", "Upgrade host must run under the transaction's original current user.");
  const bearerToken = secret(v.bearerToken), workerBearerToken = secret(v.workerBearerToken);
  if (bearerToken === workerBearerToken) throw new MaintenanceError("INVALID_INPUT", "Remote and local worker authority must use different credentials.");
  return { schemaVersion: "scr.upgrade-host-config/v1", manifest, bearerToken, workerBearerToken, port: v.port as number, connector: connector(v.connector) };
}
/** Read one preauthorized local config; neither configuration nor its path can be supplied through MCP. */
export async function readUpgradeHostConfig(directoryInput: string, expectedSha256: string, ownerId: string): Promise<UpgradeHostConfig> {
  if (!/^[a-f0-9]{64}$/u.test(expectedSha256)) throw new MaintenanceError("INVALID_INPUT", "The locally pinned configuration digest is invalid.");
  const directory = maintenanceLocalPath(directoryInput), path = join(directory, "config.json");
  if (!samePath(directory, await realpath(directory)) || !samePath(path, await realpath(path))) throw new MaintenanceError("UNSAFE_PATH", "Maintenance configuration traverses a link.");
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size < 1 || before.size > 65536) throw new MaintenanceError("UNSAFE_PATH", "Maintenance configuration is not a bounded, unlinked regular file.");
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.nlink !== 1) throw new MaintenanceError("UNSAFE_PATH", "Maintenance configuration identity changed.");
    const bytes = await handle.readFile(), after = await handle.stat();
    if (opened.size !== after.size || opened.mtimeMs !== after.mtimeMs || opened.ctimeMs !== after.ctimeMs ||
        !timingSafeEqual(createHash("sha256").update(bytes).digest(), Buffer.from(expectedSha256, "hex"))) {
      throw new MaintenanceError("MANIFEST_MISMATCH", "Maintenance configuration no longer matches its locally approved digest.");
    }
    return parseUpgradeHostConfig(JSON.parse(bytes.toString("utf8")), ownerId);
  } finally { await handle.close(); }
}
