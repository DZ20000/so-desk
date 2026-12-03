import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { MaintenanceError } from "@sovereign/update-core";

export const UPGRADE_DEADLINES_MS = Object.freeze({ handoffReady: 60_000, candidateHealth: 240_000, recoveryHealth: 120_000, totalOffline: 480_000 });
const FINISHED = new Set(["confirmed", "completed-offline", "restored-stopped", "rolled-back", "restored-original", "aborted"]);
function code(error) { return typeof error?.code === "string" && /^[A-Z][A-Z0-9_]{1,79}$/u.test(error.code) ? error.code : "WORKER_OPERATION_FAILED"; }
const PROCESS_STAGES = new Set(["capture", "tree", "exited", "launch", "stop-validate", "stop-descendant-request", "stop-descendant-wait", "stop-root-request", "stop-root-wait"]);
function processDiagnostic(error) {
  if (!["capture", "tree", "exited", "stop", "launch"].includes(error?.operation) || !PROCESS_STAGES.has(error?.stage)) return {};
  const nativeErrorCode = Number.isSafeInteger(error.nativeErrorCode) && error.nativeErrorCode >= 0 && error.nativeErrorCode <= 0xffffffff ? error.nativeErrorCode : null;
  const processId = Number.isSafeInteger(error.processId) && error.processId > 4 ? error.processId : null;
  return { nativeProcess: { operation: error.operation, stage: error.stage, nativeErrorCode, processId } };
}
/**
 * One local fixed-manifest worker advances the upgrade; reading MCP status never
 * authorizes a transition. The Windows adapter supplies only the effects below.
 * It cannot accept a shell command, executable path, URL or replacement manifest
 * from a remote request.
 */
export async function runMaintenanceWorkflow({ manifest, journal, api, effects, now = Date.now, delay }) {
  if (manifest.schemaVersion !== "scr.maintenance-manifest/v2") {
    throw new MaintenanceError("LEGACY_TRANSACTION_READ_ONLY", "Only a three-image transaction may change the installed runtime.");
  }
  const transactionId = manifest.transactionId;
  const events = () => journal.events;
  const last = name => [...events()].reverse().find(event => event.name === name);
  let offlineDeadline = last("stop-intent")?.data?.offlineDeadline ?? null;
  const finished = [...events()].reverse().find(event => FINISHED.has(event.name));
  if (finished) return { outcome: finished.name, repeated: true, ...(finished.data?.recoveryImage ? { recoveryImage: finished.data.recoveryImage } : {}) };
  const record = async (name, data = {}) => journal.append({ schemaVersion: "scr.upgrade-worker-event/v1", name, at: new Date(now()).toISOString(), data });
  // A locally resumed recovery must not exhaust the bounded transition journal.
  const note = async (name, data = {}) => { if (events().some(event => event.name === name && isDeepStrictEqual(event.data, data))) return; try { await record(name, data); } catch { /* Recovery uses fixed image and OS ownership, even when diagnostics cannot be written. */ } };
  function authorizedForward() {
    if (now() > Date.parse(manifest.expiresAt)) throw new MaintenanceError("AUTHORIZATION_EXPIRED", "The prepared upgrade has expired.");
    if (offlineDeadline !== null && now() >= offlineDeadline) throw new MaintenanceError("OFFLINE_DEADLINE", "The fixed offline deadline requires restoration.");
  }
  async function status() {
    const value = await api.status();
    if (value.transactionId !== transactionId || value.original?.manifestSha256 !== manifest.original.manifestSha256 || value.candidate.manifestSha256 !== manifest.candidate.manifestSha256 ||
        value.rollback.manifestSha256 !== manifest.rollback.manifestSha256) throw new MaintenanceError("TRANSACTION_MISMATCH", "Worker and maintenance host do not own the same fixed image.");
    return value;
  }
  async function checkAction() {
    authorizedForward();
    const value = await status();
    if (value.requestedAction !== null) throw new MaintenanceError(value.requestedAction === "abort" ? "REQUESTED_ABORT" : "REQUESTED_ROLLBACK", "The requested fixed upgrade action must be executed.");
    return value;
  }
  async function progress(phase, verification = null, failureCode = null, forward = false) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = forward ? await checkAction() : await status();
      if (current.phase === phase) return current;
      try {
        return await api.progress({ transactionId, expectedRevision: current.revision, phase, verification, failureCode });
      } catch (error) { if (error?.code !== "STALE_REVISION" || attempt === 2) throw error; }
    }
  }
  async function returnConnection() {
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await status();
      if (current.externalRouteOwner === "maintenance") {
        try { await api.releaseConnection({ transactionId, expectedRevision: current.revision, requestId: randomUUID() }); }
        catch (error) { if (error?.code === "STALE_REVISION" && attempt < 2) continue; throw error; }
      }
      // A failed offline handoff can have stopped the main process without ever
      // acquiring an external connector. Its exact held marker can still be
      // released after a verified rollback; no fictitious connector stop is recorded.
      await effects.releaseOwner();
      await note("owner-returned");
      return;
    }
  }
  async function selectRecoveryImage(current) {
    const selected = last("recovery-image-selected")?.data?.role;
    if (selected === "rollback") return selected;
    const neverAuthorized = current.candidateStartAuthorized === false && !last("candidate-launch-intent") && !last("candidate-launched") &&
      !last("rollback-launch-intent") && !last("rollback-launched");
    if (selected === "original" && (!neverAuthorized || await effects.hasProfileLaunch())) {
      throw new MaintenanceError("RECOVERY_IMAGE_CONFLICT", "Original-image recovery lost its proof that the candidate never opened the profile.");
    }
    if (selected === "original") return selected;
    const role = neverAuthorized && !await effects.hasProfileLaunch() ? "original" : "rollback";
    // Selection must be durable before the first restoration write. Re-entry
    // cannot later mistake a compatible rollback for a never-started original.
    await record("recovery-image-selected", { role, candidateStartAuthorized: current.candidateStartAuthorized ?? null });
    return role;
  }
  async function resumeRecoveredImage(role, pin, reason) {
    await returnConnection();
    if (await effects.connectionIntent() === "stopped") {
      await effects.restoreWatchdog();
      await note("restored-stopped", { verifiedRelease: pin, recoveryImage: role, runtimeStarted: false, watchdogRestored: true, reason: "USER_STOPPED_CONNECTION" });
      return { outcome: "restored-stopped", reason, recoveryImage: role, verifiedRelease: pin, runtimeStarted: false, watchdogRestored: true };
    }
    if (role === "rollback" && !last("rollback-launch-intent")) await note("rollback-launch-intent", { rollback: manifest.rollback });
    const processIdentity = await effects.startImage(role);
    await note(role + "-launched", { processIdentity });
    await effects.verifyMain(role, processIdentity, now() + UPGRADE_DEADLINES_MS.recoveryHealth);
    await effects.restoreWatchdog();
    const outcome = role === "original" ? "restored-original" : "rolled-back";
    await note(outcome, { verifiedRelease: pin, processIdentity, recoveryImage: role });
    return { outcome, reason, recoveryImage: role, verifiedRelease: pin };
  }
  async function restore(reason) {
    await note("recovery-started", { reason });
    let current = await status();
    if (current.phase === "succeeded" && current.externalRouteOwner === "released") {
      try { await effects.restoreWatchdog(); } catch (error) { await note("cleanup-deferred", { reason: code(error) }); }
      const outcome = await effects.connectionIntent() === "stopped" ? "completed-offline" : "confirmed";
      await note(outcome, { recoveredCompletion: true });
      return { outcome, repeated: true };
    }
    if (["rolled-back", "restored-original"].includes(current.phase)) {
      const role = current.phase === "restored-original" ? "original" : "rollback";
      const pin = role === "original" ? await effects.verifyOriginal() : await effects.verifyRollback();
      return resumeRecoveredImage(role, pin, reason);
    }
    if (!current.stopBoundaryCrossed) {
      let originalExited = false;
      if (last("retirement-waiting")) {
        try { await effects.stopKnownMain("recover"); originalExited = true; }
        catch (error) {
          if (error?.code !== "OWNER_RETIREMENT_REQUIRED") throw error;
          // A partial exit is not a healthy old owner. Keep its recovery state.
          await effects.assertOriginalServing();
        }
      }
      const pin = await effects.verifyOriginal();
      try { await progress("aborted", pin); }
      catch (error) {
        // The native commit and an abort compete on the existing revision fence.
        if (error?.code === "ROLLBACK_REQUIRED") return restore(reason);
        throw error;
      }
      await returnConnection();
      if (originalExited && await effects.connectionIntent() !== "stopped") {
        const original = await effects.startImage("original");
        await effects.verifyMain("original", original, now() + UPGRADE_DEADLINES_MS.recoveryHealth);
      }
      await effects.restoreWatchdog();
      await note("aborted", { verifiedRelease: pin, originalRuntimeRestarted: originalExited });
      return { outcome: "aborted", reason };
    }
    const recoveryImage = await selectRecoveryImage(current);
    if (current.externalRouteOwner === "released") {
      // Claim only this transaction's prior marker, then stop the exact owned
      // candidate before restarting the maintenance connector.
      await effects.holdOwner("recover");
      await effects.stopKnownMain("recover");
      current = await status();
      await api.recoverConnection({ transactionId, expectedRevision: current.revision, requestId: randomUUID() });
    } else {
      await effects.stopKnownMain("recover");
      if (current.phase !== "rolling-back") await progress("rolling-back");
    }
    const pin = recoveryImage === "original" ? await effects.restoreOriginal() : await effects.restoreRollback();
    await progress(recoveryImage === "original" ? "restored-original" : "rolled-back", pin);
    return resumeRecoveredImage(recoveryImage, pin, reason);
  }
  try {
    // Re-entering an unfinished stopped transaction never repeats a forward
    // replacement. Its immutable image backups and observed identities drive recovery.
    if (last("stop-intent") || last("retirement-waiting")) return await restore("WORKER_INTERRUPTED");
    // A prepared Scheduler trigger is read-only. Only the native caller advances
    // handoff-pending after it has quiesced and drained its real resources.
    const prepared = await status();
    if (prepared.phase === "prepared" && prepared.requestedAction === null) return { outcome: "prepared" };
    await record("worker-started");
    await checkAction();
    await effects.prepareImage();
    await record("backup-ready", { original: manifest.original, rollback: manifest.rollback });
    await checkAction();
    await effects.preflight();
    await record("recovery-preflight-verified");
    await effects.holdOwner("begin");
    await effects.assertOriginal();
    await effects.pauseWatchdog();
    await record("retirement-waiting");
    await progress("retirement-pending", null, null, true);
    const retirementDeadline = now() + 90_000;
    for (;;) {
      const current = await checkAction();
      if (current.phase === "stopping" && current.stopBoundaryCrossed) {
        if (offlineDeadline === null) {
          offlineDeadline = now() + UPGRADE_DEADLINES_MS.totalOffline;
          await record("stop-intent", { offlineDeadline });
        }
        try { await effects.stopKnownMain(); break; }
        catch (error) { if (error?.code !== "OWNER_RETIREMENT_REQUIRED") throw error; }
      } else if (current.phase !== "retirement-pending") {
        throw new MaintenanceError("RETIREMENT_STATE_CHANGED", "The native retirement changed before the old owner exited.");
      }
      if (now() >= retirementDeadline) throw new MaintenanceError("RETIREMENT_TIMEOUT", "The old Runtime owner remains alive; its image was not changed.");
      await delay(250);
    }
    await record("main-stopped");
    await progress("maintenance-ready");
    const readyDeadline = Math.min(offlineDeadline, now() + UPGRADE_DEADLINES_MS.handoffReady);
    for (;;) {
      const current = await checkAction();
      if (current.connector?.configured === true && current.connector.localReady === true) break;
      if (current.connector?.configured === false) break; // A fixed local-only installation has no external connector to await.
      if (now() >= readyDeadline) throw new MaintenanceError("HANDOFF_FAILED", "The independent connector did not become ready within the fixed deadline.");
      await delay(500);
    }
    await progress("switching", null, null, true);
    await effects.installCandidate(checkAction);
    await record("candidate-installed", { candidate: manifest.candidate });
    await progress("starting", null, null, true);
    await record("candidate-launch-intent", { candidate: manifest.candidate });
    const candidate = await effects.startImage("candidate");
    await record("candidate-launched", { processIdentity: candidate });
    const confirmationDeadline = Math.min(offlineDeadline, now() + UPGRADE_DEADLINES_MS.candidateHealth);
    await progress("verifying", null, null, true);
    await effects.verifyMain("candidate-local", candidate, confirmationDeadline, checkAction);
    const pin = await effects.verifyCandidate();
    await progress("verified", pin, null, true);
    await record("local-image-verified", { candidate: pin, confirmationDeadline });
    await checkAction();
    await returnConnection();
    const connected = await effects.verifyMain("candidate-connected", candidate, confirmationDeadline);
    const confirmation = connected.connectionIntent === "stopped" ? { connectionIntent: "stopped" } : await effects.waitConfirmation(candidate, confirmationDeadline);
    if (confirmation.connectionIntent === "stopped") {
      await effects.verifyCandidate();
      await progress("succeeded", pin, null, true);
      await effects.restoreWatchdog();
      await note("completed-offline", { verifiedRelease: pin, processIdentity: candidate, reason: "USER_STOPPED_CONNECTION", normalChatValidated: false });
      return { outcome: "completed-offline", normalChatValidated: false };
    }
    authorizedForward();
    await effects.verifyCandidate();
    await progress("succeeded", pin, null, true);
    await effects.restoreWatchdog();
    await record("confirmed", { verifiedRelease: pin, processIdentity: candidate });
    return { outcome: "confirmed" };
  } catch (error) {
    const reason = code(error);
    await note("worker-failed", { reason, ...processDiagnostic(error) });
    try { return await restore(reason); }
    catch (recoveryError) {
      const recoveryCode = code(recoveryError);
      await note("recovery-blocked", { reason: recoveryCode, originalReason: reason, ...processDiagnostic(recoveryError) });
      // The adapter's emergency path closes only its owned scheduler host and
      // restores the same pinned image. Its failure still runs the final cleanup.
      if (["MAINTENANCE_HOST_UNAVAILABLE", "JOURNAL_WRITE_FAILED", "JOURNAL_LIMIT"].includes(recoveryCode)) {
        try { return await effects.emergencyRestore({ journal, reason }); }
        catch (error) { await note("emergency-recovery-blocked", { reason: code(error) }); }
      }
      let watchdogRestored = false;
      try { await effects.restoreWatchdog(); watchdogRestored = true; }
      catch (error) { await note("cleanup-deferred", { reason: code(error) }); }
      try { await progress("failed", null, last("stop-intent") ? "ROLLBACK_FAILED" : "VERIFY_FAILED"); } catch { /* Keep the durable local evidence. */ }
      const detail = { reason, recoveryCode, watchdogRestored };
      if (!last("recovery-notification-requested")) {
        try { await effects.reportRecoveryFailure(detail); await note("recovery-notification-requested"); }
        catch (error) { await note("notification-failed", { reason: code(error) }); }
      }
      // Keep the host/connector and ownership evidence, but withdraw the minute
      // trigger. A blocked recovery needs explicit local repair, not silent loops.
      await effects.suspendRecovery();
      await note("recovery-suspended", detail);
      return { outcome: "recovery-blocked", ...detail, requiresLocalRepair: true };
    }
  }
}
