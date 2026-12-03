import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile, link } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MaintenanceJournal } from "../src/maintenance-journal.js";
import { MaintenanceTransaction, type MaintenancePhase } from "../src/maintenance-transaction.js";
import { parseMaintenanceManifest, maintenanceOriginalPin, type MaintenanceManifest } from "../src/maintenance-manifest.js";

let directory = "";
const handles: MaintenanceTransaction[] = [];
const journals: MaintenanceJournal[] = [];
const owner = "uid:1000";
let manifest: MaintenanceManifest;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "scr-maintenance-test-"));
  manifest = { schemaVersion: "scr.maintenance-manifest/v2", transactionId: randomUUID(), ownerId: owner,
    createdAt: new Date(Date.now() - 1_000).toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString(),
    original: { releaseId: "original-018", manifestSha256: "f".repeat(64) },
    candidate: { releaseId: "candidate-018", manifestSha256: "a".repeat(64) }, rollback: { releaseId: "previous-018", manifestSha256: "b".repeat(64) },
    executionPolicy: "current-user-fixed-transaction" };
});
afterEach(async () => {
  await Promise.allSettled(handles.splice(0).map(handle => handle.close()));
  await Promise.allSettled(journals.splice(0).map(journal => journal.close()));
  await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});
async function open(plan = manifest, now?: () => number): Promise<MaintenanceTransaction> {
  const journal = await MaintenanceJournal.open(join(directory, "journal"), plan, owner); journals.push(journal);
  const handle = await MaintenanceTransaction.open(journal, now); handles.push(handle); return handle;
}
function command(handle: MaintenanceTransaction, requestId = randomUUID()) {
  return { transactionId: manifest.transactionId, expectedRevision: handle.status(manifest.transactionId).revision, requestId };
}
async function progress(handle: MaintenanceTransaction, phase: MaintenancePhase, verification = null as MaintenanceManifest["candidate"] | null, failureCode = null as "VERIFY_FAILED" | null) {
  return handle.recordProgress({ transactionId: manifest.transactionId, expectedRevision: handle.status(manifest.transactionId).revision, phase, verification, failureCode });
}
describe("Fixed maintenance transaction", () => {
  it("durably queues an action, recovers under a new process identity, and deduplicates its exact request", async () => {
    const first = await open(), input = command(first);
    const receipt = await first.request("abort", input);
    expect(receipt.execution).toBe("awaiting-local-worker");
    expect(receipt.status.phase).toBe("prepared");
    expect(receipt.status.requestedAction).toBe("abort");
    await first.close();
    const recovered = await open();
    expect(recovered.hostInstanceId).not.toBe(first.hostInstanceId);
    expect(recovered.status(manifest.transactionId).recoveryRequired).toBe(true);
    const replay = await recovered.request("abort", input);
    expect(replay.duplicate).toBe(true);
    expect(replay.acceptedRevision).toBe(receipt.acceptedRevision);
    await expect(recovered.request("rollback", input)).rejects.toMatchObject({ code: "REPLAY_CONFLICT" });
    await progress(recovered, "aborted", maintenanceOriginalPin(manifest));
    expect(recovered.status(manifest.transactionId).recoveryRequired).toBe(false);
  });
  it("rejects another transaction, unknown command fields and stale revisions without appending", async () => {
    const handle = await open();
    await expect(handle.request("abort", { ...command(handle), transactionId: randomUUID() })).rejects.toMatchObject({ code: "TRANSACTION_MISMATCH" });
    await expect(handle.request("abort", { ...command(handle), command: "arbitrary shell" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(handle.request("abort", { ...command(handle), expectedRevision: 5 })).rejects.toMatchObject({ code: "STALE_REVISION" });
    expect(handle.status(manifest.transactionId).revision).toBe(1);
  });
  it("serializes simultaneous commands so one stale request cannot replay effects", async () => {
    const handle = await open();
    const outcomes = await Promise.allSettled([handle.request("abort", command(handle)), handle.request("abort", command(handle))]);
    expect(outcomes.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter(result => result.status === "rejected")).toHaveLength(1);
    expect(handle.status(manifest.transactionId).revision).toBe(2);
  });
  it("fences the stop boundary and requires the exact verified rollback release", async () => {
    const handle = await open();
    await expect(handle.request("rollback", command(handle))).rejects.toMatchObject({ code: "ROLLBACK_UNAVAILABLE" });
    await expect(progress(handle, "switching")).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    await progress(handle, "handoff-pending"); await progress(handle, "maintenance-ready"); await progress(handle, "stopping");
    await expect(handle.request("abort", command(handle))).rejects.toMatchObject({ code: "ROLLBACK_REQUIRED" });
    await handle.request("rollback", command(handle));
    await expect(progress(handle, "switching")).rejects.toMatchObject({ code: "ACTION_PENDING" });
    await progress(handle, "rolling-back");
    await expect(progress(handle, "rolled-back", manifest.candidate)).rejects.toMatchObject({ code: "VERIFICATION_REQUIRED" });
    await progress(handle, "rolled-back", manifest.rollback);
    expect(handle.status(manifest.transactionId)).toMatchObject({ phase: "rolled-back", requestedAction: null, verifiedRelease: manifest.rollback });
  });
  it("keeps legacy journals readable but cannot generate or advance a legacy transaction", async () => {
    const { original: _original, ...v2 } = manifest as Extract<MaintenanceManifest, { schemaVersion: "scr.maintenance-manifest/v2" }>;
    const legacy = parseMaintenanceManifest({ ...v2, schemaVersion: "scr.maintenance-manifest/v1" });
    await expect(open(legacy)).rejects.toMatchObject({ code: "LEGACY_TRANSACTION_READ_ONLY" });
    const saved = await MaintenanceJournal.open(join(directory, "journal"), legacy, owner);
    await saved.append({ type: "created", at: new Date().toISOString() }); await saved.close();
    const historical = await open(legacy);
    expect(historical.status(legacy.transactionId).phase).toBe("prepared");
    await expect(historical.request("abort", command(historical))).rejects.toMatchObject({ code: "LEGACY_TRANSACTION_READ_ONLY" });
  });
  it("verifies the original before stop and refuses it as the post-stop rollback", async () => {
    const handle = await open();
    await expect(progress(handle, "aborted", manifest.rollback)).rejects.toMatchObject({ code: "VERIFICATION_REQUIRED" });
    await progress(handle, "handoff-pending"); await progress(handle, "stopping"); await progress(handle, "rolling-back");
    await expect(progress(handle, "rolled-back", maintenanceOriginalPin(manifest))).rejects.toMatchObject({ code: "VERIFICATION_REQUIRED" });
    await progress(handle, "rolled-back", manifest.rollback);
  });
  it("restores the exact original after a partial switch only before candidate startup was authorized", async () => {
    const handle = await open();
    for (const step of ["handoff-pending", "stopping", "maintenance-ready", "switching", "rolling-back"] as MaintenancePhase[]) await progress(handle, step);
    expect(handle.status(manifest.transactionId).candidateStartAuthorized).toBe(false);
    await expect(progress(handle, "restored-original", manifest.rollback)).rejects.toMatchObject({ code: "VERIFICATION_REQUIRED" });
    await progress(handle, "restored-original", maintenanceOriginalPin(manifest));
    await handle.releaseConnection(command(handle));
    await handle.close();
    const reopened = await open();
    expect(reopened.status(manifest.transactionId)).toMatchObject({ phase: "restored-original", candidateStartAuthorized: false,
      verifiedRelease: maintenanceOriginalPin(manifest), externalRouteOwner: "released", recoveryRequired: false });
    await expect(reopened.request("rollback", command(reopened))).rejects.toMatchObject({ code: "TRANSACTION_CLOSED" });
  });
  it("keeps startup authorization across failure, rollback and process restart so original bytes cannot reopen a migrated profile", async () => {
    const handle = await open();
    for (const step of ["handoff-pending", "stopping", "maintenance-ready", "switching", "starting"] as MaintenancePhase[]) await progress(handle, step);
    await progress(handle, "failed", null, "VERIFY_FAILED");
    await handle.close();
    const reopened = await open();
    expect(reopened.status(manifest.transactionId).candidateStartAuthorized).toBe(true);
    await progress(reopened, "rolling-back");
    await expect(progress(reopened, "restored-original", maintenanceOriginalPin(manifest))).rejects.toMatchObject({ code: "CANDIDATE_MAY_HAVE_STARTED" });
    await progress(reopened, "rolled-back", manifest.rollback);
    expect(reopened.status(manifest.transactionId)).toMatchObject({ phase: "rolled-back", candidateStartAuthorized: true, verifiedRelease: manifest.rollback });
  });
  it("never treats an accepted abort or unverified start as completion", async () => {
    const handle = await open();
    await handle.request("abort", command(handle));
    await expect(progress(handle, "handoff-pending")).rejects.toMatchObject({ code: "ACTION_PENDING" });
    await expect(progress(handle, "aborted")).rejects.toMatchObject({ code: "VERIFICATION_REQUIRED" });
    expect(handle.status(manifest.transactionId).phase).toBe("prepared");
  });
  it("keeps recovered status readable after authorization expires, while rejecting new commands", async () => {
    const handle = await open(); await handle.close();
    const expired = await open(manifest, () => Date.parse(manifest.expiresAt) + 1);
    expect(expired.status(manifest.transactionId).phase).toBe("prepared");
    await expect(expired.request("abort", command(expired))).rejects.toMatchObject({ code: "AUTHORIZATION_EXPIRED" });
  });
  it("enforces a single OS-held owner and only releases its own lease", async () => {
    const handle = await open();
    await expect(open()).rejects.toMatchObject({ code: "OWNER_BUSY" });
    await handle.close();
    expect((await open()).status(manifest.transactionId).revision).toBe(1);
  });
  it("rejects changed manifests and a different current user", async () => {
    const handle = await open(); await handle.close();
    await expect(open({ ...manifest, candidate: { ...manifest.candidate, manifestSha256: "c".repeat(64) } })).rejects.toMatchObject({ code: "MANIFEST_MISMATCH" });
    await expect(MaintenanceJournal.open(join(directory, "other"), manifest, "uid:1001")).rejects.toMatchObject({ code: "OWNER_MISMATCH" });
  });
  it("detects altered journal bytes rather than recovering an invented phase", async () => {
    const handle = await open(); await handle.close();
    const path = join(directory, "journal", "00000001.json");
    const record = JSON.parse(await readFile(path, "utf8")) as { event: { at: string } };
    record.event.at = new Date(Date.now() + 30_000).toISOString();
    await writeFile(path, JSON.stringify(record));
    await expect(open()).rejects.toMatchObject({ code: "JOURNAL_CORRUPT" });
  });
  it("refuses a hard-linked journal record", async () => {
    const handle = await open(); await handle.close();
    await link(join(directory, "journal", "00000001.json"), join(directory, "linked.json"));
    await expect(open()).rejects.toMatchObject({ code: "UNSAFE_JOURNAL" });
  });
  it("publishes only scoped status facts without owner identities or implicit Chat continuity claims", async () => {
    const handle = await open();
    const status = handle.status(manifest.transactionId), serialized = JSON.stringify(status);
    expect(status.chatContinuity).toBe("not-yet-validated");
    expect(serialized).not.toContain(owner); expect(serialized).not.toContain(directory);
    expect(status.candidate).toEqual(manifest.candidate);
  });
  it("bounds manifest lifetime and rejects extra execution or path authority", () => {
    expect(() => parseMaintenanceManifest({ ...manifest, execute: "powershell" })).toThrow();
    expect(() => parseMaintenanceManifest({ ...manifest, expiresAt: new Date(Date.parse(manifest.createdAt) + 25 * 3_600_000).toISOString() })).toThrow();
    expect(() => parseMaintenanceManifest({ ...manifest, rollback: manifest.candidate })).toThrow();
  });
  it("records a real stop before offline handoff without making the stopped runtime abortable", async () => {
    const handle = await open();
    await progress(handle, "handoff-pending"); await progress(handle, "stopping");
    expect(handle.status(manifest.transactionId).externalRouteOwner).toBe("main");
    await progress(handle, "maintenance-ready");
    expect(handle.status(manifest.transactionId).externalRouteOwner).toBe("maintenance");
    await expect(handle.request("abort", command(handle))).rejects.toMatchObject({ code: "ROLLBACK_REQUIRED" });
    await expect(progress(handle, "stopping")).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    await progress(handle, "switching");
  });
  it("cannot replace an image during a handoff that has not stopped the runtime", async () => {
    const handle = await open(); await progress(handle, "handoff-pending"); await progress(handle, "maintenance-ready");
    await expect(progress(handle, "switching")).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    await handle.request("abort", command(handle)); await progress(handle, "aborted", maintenanceOriginalPin(manifest));
  });
  it("returns ownership only after verification and fences a local connection-recovery rollback", async () => {
    const handle = await open();
    for (const step of ["handoff-pending", "stopping", "maintenance-ready", "switching", "starting", "verifying"] as MaintenancePhase[]) await progress(handle, step);
    await expect(handle.releaseConnection(command(handle))).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    await progress(handle, "verified", manifest.candidate);
    const firstRelease = command(handle); await handle.releaseConnection(firstRelease);
    expect(handle.status(manifest.transactionId).externalRouteOwner).toBe("released");
    await expect(handle.request("rollback", command(handle))).rejects.toMatchObject({ code: "TRANSACTION_CLOSED" });
    const recovery = command(handle); await handle.recoverConnection(recovery);
    expect(handle.status(manifest.transactionId)).toMatchObject({ phase: "rolling-back", externalRouteOwner: "maintenance", verifiedRelease: null });
    const revision = handle.status(manifest.transactionId).revision;
    await handle.recoverConnection(recovery);
    expect(handle.status(manifest.transactionId).revision).toBe(revision);
    await expect(handle.releaseConnection(recovery)).rejects.toMatchObject({ code: "REPLAY_CONFLICT" });
    await progress(handle, "rolled-back", manifest.rollback);
    const finalRelease = command(handle); await handle.releaseConnection(finalRelease);
    await handle.close(); const reopened = await open();
    expect(reopened.status(manifest.transactionId)).toMatchObject({ phase: "rolled-back", externalRouteOwner: "released", recoveryRequired: false });
    await reopened.releaseConnection(firstRelease);
    expect(reopened.status(manifest.transactionId).externalRouteOwner).toBe("released");
  });
  it("expired authorization blocks forward work while retaining fixed-image recovery", async () => {
    let now = Date.now(); const handle = await open(manifest, () => now);
    await progress(handle, "handoff-pending"); await progress(handle, "stopping"); now = Date.parse(manifest.expiresAt) + 1;
    await expect(progress(handle, "switching")).rejects.toMatchObject({ code: "AUTHORIZATION_EXPIRED" });
    await progress(handle, "rolling-back"); await progress(handle, "rolled-back", manifest.rollback);
  });
  it("a pre-stop failure can still end in a verified abort", async () => {
    const handle = await open(); await progress(handle, "failed", null, "VERIFY_FAILED");
    await handle.request("abort", command(handle)); await progress(handle, "aborted", maintenanceOriginalPin(manifest));
    expect(handle.status(manifest.transactionId).phase).toBe("aborted");
  });
});
