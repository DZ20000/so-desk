// Private stdio operations for the native supervisor; never a Gateway tool.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { MaintenanceError, maintenanceRecord } from "@sovereign/update-core";
import { readMaintenanceOwner, writeMaintenanceMainIntent } from "@sovereign/control-plane";
import { readUpgradeHostConfig } from "./upgrade-host-config.ts";
import { verifyUpgradeHostCurrentUser } from "./upgrade-host-current-user.ts";
import { parseUpgradeWorkerPlan, readPinnedUpgradeJson, sameUpgradePath } from "./upgrade-worker-plan.ts";
import { imageFile, imageShellPath, parseImagePlan } from "./upgrade-image.mjs";
import { captureProcessIdentity, readOwnedLaunch } from "./upgrade-windows-process.mjs";
import { maintenanceTaskStatus, startMaintenanceTask } from "./upgrade-scheduler.mjs";
import { createUpgradeWorkerClient } from "./upgrade-worker-client.mjs";

const PROTOCOL = "scr.native-maintenance-retirement/v1";
const HASH = /^[a-f0-9]{64}$/u;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
function fail(code) { throw new MaintenanceError(code, "The prepared maintenance transaction cannot retire this Runtime owner."); }
function sameIdentity(a, b) {
  return a !== null && a.pid === b.pid && a.createdAt === b.createdAt && a.sessionId === b.sessionId &&
    a.parentProcessId === b.parentProcessId && sameUpgradePath(a.executable, b.executable);
}
async function prepared(input, context) {
  const value = maintenanceRecord(input, ["operation", "transactionId", "configSha256", "workerPlanSha256"], "Native maintenance operation");
  if (!["check", "start", "abort", "status"].includes(value.operation) || !UUID.test(value.transactionId) ||
      !HASH.test(value.configSha256) || !HASH.test(value.workerPlanSha256)) fail("INVALID_NATIVE_MAINTENANCE_INPUT");
  const directory = join(context.userDataPath, "maintenance", "transactions", value.transactionId);
  const ownerId = await verifyUpgradeHostCurrentUser(directory);
  const config = await readUpgradeHostConfig(directory, value.configSha256, ownerId);
  if (config.manifest.schemaVersion !== "scr.maintenance-manifest/v2") fail("LEGACY_TRANSACTION_READ_ONLY");
  if (config.manifest.transactionId !== value.transactionId || (["check", "start"].includes(value.operation) && Date.now() > Date.parse(config.manifest.expiresAt))) fail("TRANSACTION_MISMATCH");
  const plan = parseUpgradeWorkerPlan(await readPinnedUpgradeJson(join(directory, "worker-plan.json"), value.workerPlanSha256), config.manifest, directory);
  if (!sameUpgradePath(plan.userDataPath, context.userDataPath) || plan.original.root.pid !== context.parentPid ||
      !sameIdentity(await captureProcessIdentity(context.parentPid), plan.original.root)) fail("ORIGINAL_PROCESS_CHANGED");
  const own = plan.original.descendants.find(item => item.pid === process.pid);
  if (!own || !sameIdentity(await captureProcessIdentity(process.pid), own)) fail("RUNTIME_OWNER_CHANGED");
  const receipt = await readPinnedUpgradeJson(join(directory, "worker-task-receipt.json"), null, 65536);
  if (receipt.schemaVersion !== "scr.maintenance-task-receipt/v1" || receipt.role !== "worker" ||
      receipt.taskName !== "SovereignMaintenanceWorker-" + value.transactionId || receipt.ownerId !== ownerId ||
      receipt.pins?.configSha256 !== value.configSha256 || receipt.pins?.workerPlanSha256 !== value.workerPlanSha256 ||
      !sameUpgradePath(receipt.pins?.stateDirectory ?? "", directory)) fail("WORKER_SCOPE_MISMATCH");
  // Old workers can force-stop a tree. Use only the installed, versioned worker
  // bytes from the exact original installed image, never merely a claimed capability.
  const image = parseImagePlan(plan.imagePlan);
  if (image.schemaVersion !== "scr.fixed-maintenance-image/v2") fail("WORKER_IMAGE_PIN_MISMATCH");
  const manifestPin = image.original.files.find(file => file.path === "runtime-manifest.json");
  if (!manifestPin) fail("MAINTENANCE_PROTOCOL_UNAVAILABLE");
  const runtime = await readPinnedUpgradeJson(join(plan.installRoot, "runtime-manifest.json"), manifestPin.sha256, 262144);
  if (runtime.maintenance?.worker?.retirementProtocol !== PROTOCOL) fail("MAINTENANCE_PROTOCOL_UNAVAILABLE");
  for (const [key, pin] of [["host", "hostBundleSha256"], ["worker", "workerBundleSha256"]]) {
    const descriptor = runtime.maintenance[key];
    const expectedPath = "upgrade-" + key + ".cjs";
    if (descriptor?.path !== expectedPath || descriptor.sha256 !== receipt.pins[pin] ||
        (await imageFile(join(plan.installRoot, expectedPath)))?.sha256 !== descriptor.sha256 ||
        (await imageFile(join(directory, "runner", expectedPath)))?.sha256 !== descriptor.sha256) fail("MAINTENANCE_PROTOCOL_UNAVAILABLE");
  }
  const api = createUpgradeWorkerClient({ stateDirectory: directory, config });
  const state = await api.status();
  if (state.transactionId !== value.transactionId || state.original?.manifestSha256 !== config.manifest.original.manifestSha256 || state.candidate.manifestSha256 !== config.manifest.candidate.manifestSha256 ||
      state.rollback.manifestSha256 !== config.manifest.rollback.manifestSha256) fail("TRANSACTION_MISMATCH");
  return { value, directory, config, plan, receipt, api, state };
}
function idle(context) {
  const state = context.status();
  if (state.resourceDrain !== "scr.runtime-resource-drain/v1" || state.role !== "active" || state.promoted !== true ||
      state.controlQuiesced !== true || state.activeControlRequestCount !== 0 || state.checkpointId === null) fail("RESOURCE_DRAIN_REQUIRED");
  context.assertResourceIdle();
}
function scopeResult(plan, phase) {
  return { protocol: PROTOCOL, transactionId: plan.transactionId, generation: plan.owner.generation, phase };
}
// The existing native health monitor asks this private, read-only operation.
// A local request grants no kill authority: the shell still drains real resources
// through retire_for_restart, and an unresponsive/busy owner remains alive.
async function recoveryRequested(context, createdAtFileTime) {
  const owner = await readMaintenanceOwner(context.userDataPath);
  if (owner.kind !== "held") return { requested: false };
  let request;
  try { request = await readPinnedUpgradeJson(join(owner.owner.stateDirectory, "recovery-request.json"), null, 16384); }
  catch (error) { if (error.code === "ENOENT") return { requested: false }; throw error; }
  const value = maintenanceRecord(request, ["schemaVersion", "transactionId", "generation", "role", "main", "configSha256", "workerPlanSha256"], "Native recovery request");
  if (value.schemaVersion !== "scr.maintenance-recovery-request/v1" || value.transactionId !== owner.owner.transactionId ||
      value.generation !== owner.owner.generation || !["candidate", "rollback"].includes(value.role) ||
      !HASH.test(value.configSha256) || !HASH.test(value.workerPlanSha256)) fail("RECOVERY_SCOPE_MISMATCH");
  if (value.main?.pid !== context.parentPid) return { requested: false };
  const directory = owner.owner.stateDirectory, ownerId = await verifyUpgradeHostCurrentUser(directory);
  const config = await readUpgradeHostConfig(directory, value.configSha256, ownerId);
  const plan = parseUpgradeWorkerPlan(await readPinnedUpgradeJson(join(directory, "worker-plan.json"), value.workerPlanSha256), config.manifest, directory);
  if (plan.owner.manifestSha256 !== owner.owner.manifestSha256 || plan.owner.generation !== owner.owner.generation ||
      !sameUpgradePath(plan.userDataPath, context.userDataPath)) fail("RECOVERY_SCOPE_MISMATCH");
  const image = parseImagePlan(plan.imagePlan), release = image[value.role], shellPath = imageShellPath(release);
  const launch = await readOwnedLaunch({ executable: join(plan.installRoot, shellPath), sha256: release.files.find(file => file.path === shellPath).sha256,
    transactionId: plan.transactionId, role: value.role, userDataPath: plan.userDataPath, receiptDirectory: join(directory, "launches") });
  if (!launch || !sameIdentity(launch.process, value.main)) fail("RECOVERY_SCOPE_MISMATCH");
  // The native parent queries its own creation FILETIME directly. Do not repeat
  // the full PowerShell identity capture that may have triggered recovery.
  const birth = value.main.createdAt;
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/u.test(birth) || !Number.isFinite(Date.parse(birth)) ||
      (BigInt(Date.parse(birth))*10000n + BigInt(birth.slice(23,27)) + 116444736000000000n).toString() !== createdAtFileTime) fail("RECOVERY_SCOPE_MISMATCH");
  return { requested: true, transactionId: plan.transactionId, generation: plan.owner.generation, processId: context.parentPid };
}
export async function handleMaintenanceWorkerRequest(input, context) {
  if (input?.operation === "recovery-status") {
    const value = maintenanceRecord(input, ["operation", "createdAtFileTime"], "Native recovery observation");
    if (typeof value.createdAtFileTime !== "string" || !/^\d{17,20}$/u.test(value.createdAtFileTime)) fail("RECOVERY_SCOPE_MISMATCH");
    return recoveryRequested(context, value.createdAtFileTime);
  }
  const { value, plan, receipt, api, state } = await prepared(input, context);
  if (value.operation === "status") return { ...scopeResult(plan, state.phase), stopBoundaryCrossed: state.stopBoundaryCrossed, requestedAction: state.requestedAction };
  if (value.operation === "check") {
    if (state.phase !== "prepared" || state.stopBoundaryCrossed || state.requestedAction !== null) fail("MAINTENANCE_ALREADY_STARTED");
    return scopeResult(plan, state.phase);
  }
  if (value.operation === "start") {
    idle(context);
    if (state.phase !== "prepared" || state.stopBoundaryCrossed || state.requestedAction !== null) fail("MAINTENANCE_ALREADY_STARTED");
    await api.progress({ transactionId: plan.transactionId, expectedRevision: state.revision,
      phase: "handoff-pending", verification: null, failureCode: null });
    await startMaintenanceTask(receipt);
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      const current = await api.status();
      if (current.requestedAction !== null || current.stopBoundaryCrossed ||
          !["handoff-pending", "retirement-pending"].includes(current.phase)) fail("MAINTENANCE_START_INTERRUPTED");
      if (current.phase === "retirement-pending") {
        idle(context);
        const owner = await readMaintenanceOwner(context.userDataPath);
        if (owner.kind !== "held" || owner.owner.transactionId !== plan.transactionId ||
            owner.owner.generation !== plan.owner.generation || owner.owner.manifestSha256 !== plan.owner.manifestSha256) fail("OWNER_MISMATCH");
        // Carry the existing native Start/Stop choice across this exact owner
        // transition, including a Stop made before a maintenance marker existed.
        const intent = context.connectionIntent();
        if (!await writeMaintenanceMainIntent(context.userDataPath, intent)) fail("MAIN_INTENT_UNCONFIRMED");
        // The existing revision fence chooses cancellation or retirement. This
        // status does not permit the worker to touch a still-live process.
        const committed = await api.progress({ transactionId: plan.transactionId, expectedRevision: current.revision,
          phase: "stopping", verification: null, failureCode: null });
        if (!committed.stopBoundaryCrossed || committed.phase !== "stopping") fail("RETIREMENT_COMMIT_UNCONFIRMED");
        return scopeResult(plan, committed.phase);
      }
      await delay(250);
    }
    fail("MAINTENANCE_START_TIMEOUT");
  }
  // Only an acknowledged pre-retirement abort permits the native gate to reopen.
  // A lost response after stopping was committed is an unknown outcome.
  let current = state;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (current.stopBoundaryCrossed || !["prepared", "handoff-pending", "retirement-pending", "aborted"].includes(current.phase)) fail("RETIREMENT_ALREADY_COMMITTED");
    if (current.phase === "aborted" || current.requestedAction === "abort") break;
    try {
      current = await api.abort({ transactionId: plan.transactionId, expectedRevision: current.revision, requestId: randomUUID() });
      break;
    } catch (error) {
      if (error?.code !== "STALE_REVISION" || attempt === 2) throw error;
      current = await api.status();
    }
  }
  if (current.requestedAction !== "abort" && current.phase !== "aborted") fail("RETIREMENT_ABORT_UNCONFIRMED");
  if (maintenanceTaskStatus(receipt).state !== "Running") await startMaintenanceTask(receipt);
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const owner = await readMaintenanceOwner(context.userDataPath);
    if (owner.kind === "invalid" || (owner.kind === "held" && owner.owner.transactionId !== plan.transactionId)) fail("OWNER_MISMATCH");
    current = await api.status();
    if (current.stopBoundaryCrossed) fail("RETIREMENT_ALREADY_COMMITTED");
    if (current.phase === "aborted" && owner.kind !== "held") return scopeResult(plan, "aborted");
    await delay(250);
  }
  fail("RETIREMENT_ABORT_UNCONFIRMED");
}
