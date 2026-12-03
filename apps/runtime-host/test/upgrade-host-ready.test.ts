import { createHash, randomBytes, randomUUID } from "node:crypto";
import { lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { UpgradeHostConfig } from "../src/upgrade-host-config.js";
import { startUpgradeHostService, type UpgradeHostHandle } from "../src/upgrade-host-service.js";
import { readPinnedUpgradeJson } from "../src/upgrade-worker-plan.js";

interface ReadyReceipt {
  schemaVersion: string;
  transactionId: string;
  hostInstanceId: string;
  processId: number;
  endpoint: string;
  workerEndpoint: string;
}
interface WorkerStatus {
  phase: string;
  revision: number;
  hostInstanceId: string;
  processId: number;
  externalRouteOwner: string;
}

describe("maintenance host identity receipt", () => {
  let directory: string, config: UpgradeHostConfig;
  const handles: UpgradeHostHandle[] = [];
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "scr-host-ready-"));
    config = {
      schemaVersion: "scr.upgrade-host-config/v1",
      manifest: {
        schemaVersion: "scr.maintenance-manifest/v2",
        transactionId: randomUUID(), ownerId: "uid:1000",
        createdAt: new Date(Date.now() - 1_000).toISOString(),
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        original: { releaseId: "original-018", manifestSha256: "f".repeat(64) },
    candidate: { releaseId: "candidate", manifestSha256: "a".repeat(64) },
        rollback: { releaseId: "rollback", manifestSha256: "b".repeat(64) },
        executionPolicy: "current-user-fixed-transaction",
      },
      bearerToken: randomBytes(32).toString("base64url"),
      workerBearerToken: randomBytes(32).toString("base64url"),
      port: 0, connector: null,
    };
  });
  afterEach(async () => {
    for (const handle of handles.splice(0)) await handle.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  async function start() {
    const host = await startUpgradeHostService(directory, config, config.manifest.ownerId);
    handles.push(host);
    return host;
  }
  async function ready() {
    return await readPinnedUpgradeJson(join(directory, "ready.json"), null, 65_536) as ReadyReceipt;
  }
  async function snapshot() {
    const path = join(directory, "ready.json");
    const bytes = await readFile(path), stat = await lstat(path, { bigint: true });
    return { sha256: createHash("sha256").update(bytes).digest("hex"), dev: stat.dev, ino: stat.ino,
      nlink: stat.nlink, size: stat.size, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs };
  }
  async function worker(host: UpgradeHostHandle, method: string, input: Record<string, unknown>) {
    const response = await fetch(host.gateway.workerEndpoint, {
      method: "POST",
      headers: { Authorization: "Bearer " + config.workerBearerToken, "Content-Type": "application/json" },
      body: JSON.stringify({ method, input }),
    });
    expect(response.status).toBe(200);
    return await response.json() as WorkerStatus;
  }
  const input = () => ({ transactionId: config.manifest.transactionId });

  it("keeps the same file identity and bytes while authenticated HTTP advances the transaction", async () => {
    const host = await start(), initialReceipt = await ready(), initialFile = await snapshot();
    let current = await worker(host, "status", input());
    expect(current).toMatchObject({ phase: "prepared", revision: 1, hostInstanceId: initialReceipt.hostInstanceId });

    for (const phase of ["handoff-pending", "stopping", "maintenance-ready", "switching", "starting", "verifying", "verified"]) {
      const previousRevision = current.revision;
      await worker(host, "progress", { ...input(), expectedRevision: previousRevision, phase,
        verification: phase === "verified" ? config.manifest.candidate : null, failureCode: null });
      current = await worker(host, "status", input());
      expect(current).toMatchObject({ phase, revision: previousRevision + 1,
        hostInstanceId: initialReceipt.hostInstanceId, processId: process.pid });
      expect(await ready()).toEqual(initialReceipt);
      expect(await snapshot()).toEqual(initialFile);
    }

    await worker(host, "release-connection", { ...input(), expectedRevision: current.revision, requestId: randomUUID() });
    current = await worker(host, "status", input());
    expect(current).toMatchObject({ phase: "verified", externalRouteOwner: "released" });
    expect(await ready()).toEqual(initialReceipt);
    expect(await snapshot()).toEqual(initialFile);

    await worker(host, "recover-connection", { ...input(), expectedRevision: current.revision, requestId: randomUUID() });
    expect(await worker(host, "status", input())).toMatchObject({ phase: "rolling-back", externalRouteOwner: "maintenance" });
    expect(await ready()).toEqual(initialReceipt);
    expect(await snapshot()).toEqual(initialFile);
  });

  it("publishes a new host instance after reopening the same durable transaction", async () => {
    const first = await start(), previous = await ready();
    await worker(first, "progress", { ...input(), expectedRevision: 1, phase: "handoff-pending",
      verification: null, failureCode: null });
    await first.close();

    const replacement = await start(), receipt = await ready();
    expect(receipt.hostInstanceId).not.toBe(previous.hostInstanceId);
    expect(receipt).toMatchObject({
      schemaVersion: "scr.upgrade-host-ready/v1", transactionId: config.manifest.transactionId,
      hostInstanceId: replacement.transaction.hostInstanceId, processId: process.pid,
      endpoint: replacement.gateway.endpoint, workerEndpoint: replacement.gateway.workerEndpoint,
    });
    expect(await worker(replacement, "status", input())).toMatchObject({
      phase: "handoff-pending", revision: 2, hostInstanceId: receipt.hostInstanceId,
    });
  });
});
