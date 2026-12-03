import { setTimeout as delay } from "node:timers/promises";

/** A successful signal request is not exit proof. Only this exact spawned child is observed. */
export async function stopOwnedAcceptanceChild(child, readLifecycle, { graceMs = 0, timeoutMs = 5000 } = {}) {
  if (!child || typeof child.kill !== "function" || typeof readLifecycle !== "function" ||
      !Number.isSafeInteger(graceMs) || graceMs < 0 || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5000 ||
      graceMs > timeoutMs) throw new Error("Invalid owned acceptance child shutdown.");
  const started = performance.now(), before = readLifecycle();
  const exited = value => value.exitObserved === true ||
    (value.spawnObserved === true && (Number.isSafeInteger(value.exitCode) || typeof value.signal === "string"));
  const absent = value => value.spawnObserved === false && value.closed === true && value.launchErrorCode !== null;
  const done = value => exited(value) || absent(value);
  let terminateRequested = false, terminateAccepted = null, terminateError = null;
  const gracefulDeadline = performance.now() + graceMs;
  while (!done(readLifecycle()) && performance.now() < gracefulDeadline) await delay(25);
  if (!done(readLifecycle())) {
    terminateRequested = true;
    try { terminateAccepted = child.kill(); }
    catch (error) { terminateError = ["EACCES", "EPERM", "ESRCH"].includes(error?.code) ? error.code : "other"; }
  }
  const deadline = started + timeoutMs;
  while (!done(readLifecycle()) && performance.now() < deadline) await delay(25);
  const after = readLifecycle();
  const observation = {
    schemaVersion: "scr.acceptance-child-exit/v1", observedAt: new Date().toISOString(),
    processId: before.processId, parentProcessId: before.parentProcessId,
    elapsedMs: Math.max(0, Math.round(performance.now() - started)), timeoutMs,
    terminateRequested, terminateAccepted, terminateError, before, after,
    exited: exited(after), neverSpawned: absent(after),
  };
  if (!done(after)) throw Object.assign(new Error("The owned acceptance child exit was not observed."),
    { code: "ACCEPTANCE_CHILD_EXIT_UNVERIFIED", childExitObservation: observation });
  return observation;
}
