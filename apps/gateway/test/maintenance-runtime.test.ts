import { randomBytes, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MaintenanceJournal } from "../../../packages/update-core/src/maintenance-journal.js";
import { MaintenanceTransaction } from "../../../packages/update-core/src/maintenance-transaction.js";
import type { MaintenanceManifest } from "../../../packages/update-core/src/maintenance-manifest.js";
import { startMaintenanceGateway, type MaintenanceGateway } from "../src/maintenance-runtime.js";

let directory = "", gateway: MaintenanceGateway | undefined, transaction: MaintenanceTransaction | undefined;
let manifest: MaintenanceManifest;
const token = randomBytes(32).toString("base64url"), workerToken = randomBytes(32).toString("base64url");
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "scr-maintenance-http-"));
  manifest = { schemaVersion: "scr.maintenance-manifest/v2", transactionId: randomUUID(), ownerId: "uid:1000",
    createdAt: new Date(Date.now() - 1_000).toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString(),
    original: { releaseId: "original-018", manifestSha256: "f".repeat(64) },
    candidate: { releaseId: "candidate-018", manifestSha256: "a".repeat(64) }, rollback: { releaseId: "previous-018", manifestSha256: "b".repeat(64) },
    executionPolicy: "current-user-fixed-transaction" };
  transaction = await MaintenanceTransaction.open(await MaintenanceJournal.open(join(directory, "journal"), manifest, "uid:1000"));
  gateway = await startMaintenanceGateway({ service: transaction, transactionId: manifest.transactionId, bearerToken: token, workerBearerToken: workerToken });
});
afterEach(async () => { await gateway?.close(); await transaction?.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
async function rpc(method: string, params: unknown, bearer = token, extraHeaders: Record<string,string> = {}) {
  const response = await fetch(gateway!.endpoint, { method: "POST", headers: { Authorization: "Bearer " + bearer,
    "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...extraHeaders },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  return { status: response.status, value: await response.json() as any };
}
describe("Independent maintenance MCP", () => {
  it("initializes a real SDK transport and exposes narrow transaction tools and read-only compatibility status", async () => {
    const initialized = await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "maintenance-test", version: "1" } });
    expect(initialized.status).toBe(200);
    expect(initialized.value.result.serverInfo.name).toBe("sovereign-maintenance");
    const listed = await rpc("tools/list", {});
    expect(listed.value.result.tools.map((tool: { name: string }) => tool.name)).toEqual(["capabilities.snapshot", "capabilities.read", "system.info", "upgrade.status", "upgrade.abort", "upgrade.rollback"]);
    for (const name of ["capabilities.snapshot", "capabilities.read", "system.info"]) {
      const compatibility = await rpc("tools/call", { name, arguments: {} });
      expect(compatibility.value.result.structuredContent.result).toMatchObject({ mode: "maintenance", normalRuntimeAvailable: false,
        transaction: { transactionId: manifest.transactionId, hostInstanceId: transaction!.hostInstanceId } });
    }
    const rejectedRead = await rpc("tools/call", { name: "capabilities.read", arguments: { toolName: "terminal.exec", input: { command: "anything" } } });
    expect(rejectedRead.value.result.isError).toBe(true);
    const status = await rpc("tools/call", { name: "upgrade.status", arguments: { transactionId: manifest.transactionId } });
    expect(status.value.result.structuredContent.result).toMatchObject({ transactionId: manifest.transactionId, phase: "prepared", chatContinuity: "not-yet-validated" });
    const unavailable = await rpc("tools/call", { name: "terminal.exec", arguments: { command: "anything" } });
    expect(unavailable.value.result.isError).toBe(true);
    expect(unavailable.value.result.structuredContent.result).toMatchObject({ execution: "blocked-before-dispatch", normalRuntimeAvailable: false });
    const guidance = unavailable.value.result.content[0].text;
    expect(guidance).toContain("Keep the current turn open");
    expect(guidance).toContain("do not send a final reply or handoff");
    expect(guidance).toContain("call system.info with {} on this same SO connection");
    expect(guidance).toContain("Wait passively about 20 seconds");
    expect(guidance).toContain("resume the same Task/run automatically");
    expect(guidance).toContain("uncertain outcome");
    expect(guidance).toContain("Do not request abort or rollback automatically");
    expect(status.value.result.content[1].text).toBe(unavailable.value.result.structuredContent.result.continuationInstructions);
    expect(transaction!.status(manifest.transactionId).revision).toBe(1);
  });
  it("requires bearer auth and refuses browser origins and foreign host headers", async () => {
    expect((await rpc("tools/list", {}, "invalid-token-value")).status).toBe(401);
    expect((await rpc("tools/list", {}, token, { Origin: "https://unexpected.invalid" })).status).toBe(403);
    const wrongHost = await new Promise<number | undefined>((resolveStatus, reject) => {
      const request = httpRequest(gateway!.endpoint, { method: "POST", headers: { Host: "unexpected.invalid",
        Authorization: "Bearer " + token, "Content-Type": "application/json" } }, response => { response.resume(); resolveStatus(response.statusCode); });
      request.once("error", reject); request.end("{}");
    });
    expect(wrongHost).toBe(403);
  });
  it("keeps worker progress authority separate from the Chat credential", async () => {
    const data = { method: "progress", input: { transactionId: manifest.transactionId, expectedRevision: 1, phase: "handoff-pending", verification: null, failureCode: null } };
    const post = (bearer: string) => fetch(gateway!.workerEndpoint, { method: "POST", headers: { Authorization: "Bearer " + bearer, "Content-Type": "application/json" }, body: JSON.stringify(data) });
    expect((await post(token)).status).toBe(401);
    const allowed = await post(workerToken);
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({ phase: "handoff-pending", revision: 2 });
    const requested = await rpc("tools/call", { name: "upgrade.abort", arguments: { transactionId: manifest.transactionId, expectedRevision: 2, requestId: randomUUID() } });
    expect(requested.value.result.structuredContent.result).toMatchObject({ accepted: true, execution: "awaiting-local-worker", status: { phase: "handoff-pending", requestedAction: "abort" } });
  });
});
