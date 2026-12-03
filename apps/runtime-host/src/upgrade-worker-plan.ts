import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { MaintenanceError, maintenanceLocalPath, maintenanceManifestDigest, maintenanceRecord, type MaintenanceManifest } from "@sovereign/update-core";
import { parseMaintenanceOwner, type MaintenanceOwner } from "@sovereign/control-plane";

export interface UpgradeProcessIdentity {
  readonly pid: number; readonly createdAt: string; readonly sessionId: number;
  readonly executable: string; readonly parentProcessId: number;
}
export interface UpgradeHealthPin {
  readonly runtimeVersion: string; readonly toolCount: number; readonly manifestDigest: string;
}
interface UpgradeWorkerPlanFields {
  readonly transactionId: string; readonly installRoot: string; readonly userDataPath: string;
  readonly imagePlan: unknown; readonly owner: MaintenanceOwner;
  readonly original: { readonly root: UpgradeProcessIdentity; readonly descendants: readonly UpgradeProcessIdentity[] };
  readonly originalConnector: UpgradeProcessIdentity | null;
  readonly rollbackSettingsSha256: string | null;
  readonly watchdog: { readonly taskName: string; readonly taskPath: string; readonly xmlSha256: string;
    readonly enabled: boolean; readonly process: UpgradeProcessIdentity | null } | null;
  readonly candidateHealth: UpgradeHealthPin; readonly rollbackHealth: UpgradeHealthPin;
  readonly hostTaskReceipt: unknown;
}
export type UpgradeWorkerPlan =
  | (UpgradeWorkerPlanFields & { readonly schemaVersion: "scr.upgrade-worker-plan/v1" })
  | (UpgradeWorkerPlanFields & { readonly schemaVersion: "scr.upgrade-worker-plan/v2"; readonly originalHealth: UpgradeHealthPin });
const HASH = /^[a-f0-9]{64}$/u;
export function sameUpgradePath(a: string, b: string): boolean {
  return process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
}
export function parseUpgradeProcessIdentity(value: unknown): UpgradeProcessIdentity {
  const v = maintenanceRecord(value, ["pid", "createdAt", "sessionId", "executable", "parentProcessId"], "Owned process");
  if (!Number.isSafeInteger(v.pid) || (v.pid as number) < 1 || !Number.isSafeInteger(v.parentProcessId) || (v.parentProcessId as number) < 0 ||
      !Number.isSafeInteger(v.sessionId) || (v.sessionId as number) < 1 || typeof v.createdAt !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/u.test(v.createdAt) || !Number.isFinite(Date.parse(v.createdAt)) || typeof v.executable !== "string") {
    throw new MaintenanceError("INVALID_PROCESS_IDENTITY", "A fixed process identity is incomplete.");
  }
  return { pid: v.pid as number, parentProcessId: v.parentProcessId as number, sessionId: v.sessionId as number,
    createdAt: v.createdAt, executable: maintenanceLocalPath(v.executable) };
}
function health(value: unknown): UpgradeHealthPin {
  const v = maintenanceRecord(value, ["runtimeVersion", "toolCount", "manifestDigest"], "Fixed runtime health");
  if (typeof v.runtimeVersion !== "string" || !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/u.test(v.runtimeVersion) ||
      !Number.isSafeInteger(v.toolCount) || (v.toolCount as number) < 1 || (v.toolCount as number) > 4096 ||
      typeof v.manifestDigest !== "string" || !HASH.test(v.manifestDigest)) throw new MaintenanceError("INVALID_HEALTH_PIN", "The expected runtime identity is invalid.");
  return { runtimeVersion: v.runtimeVersion, toolCount: v.toolCount as number, manifestDigest: v.manifestDigest };
}
export function parseUpgradeWorkerPlan(value: unknown, manifest: MaintenanceManifest, stateDirectory: string): UpgradeWorkerPlan {
  const v2 = manifest.schemaVersion === "scr.maintenance-manifest/v2";
  const v = maintenanceRecord(value, ["schemaVersion", "transactionId", "installRoot", "userDataPath", "imagePlan", "owner",
    "original", "originalConnector", "rollbackSettingsSha256", "watchdog", "candidateHealth", "rollbackHealth", "hostTaskReceipt", ...(v2 ? ["originalHealth"] : [])], "Fixed upgrade worker plan");
  if (v.schemaVersion !== (v2 ? "scr.upgrade-worker-plan/v2" : "scr.upgrade-worker-plan/v1") || v.transactionId !== manifest.transactionId ||
      typeof v.installRoot !== "string" || typeof v.userDataPath !== "string") throw new MaintenanceError("INVALID_WORKER_PLAN", "The worker plan belongs to another fixed transaction.");
  const installRoot = maintenanceLocalPath(v.installRoot), userDataPath = maintenanceLocalPath(v.userDataPath);
  const owner = parseMaintenanceOwner(v.owner, userDataPath);
  if (owner === null || owner.owner !== "maintenance" || owner.transactionId !== manifest.transactionId ||
      owner.manifestSha256 !== maintenanceManifestDigest(manifest) || owner.expiresAt !== manifest.expiresAt ||
      !sameUpgradePath(owner.stateDirectory, stateDirectory)) throw new MaintenanceError("INVALID_WORKER_PLAN", "The worker and main runtime must share the exact prepared ownership marker.");
  const original = maintenanceRecord(v.original, ["root", "descendants"], "Original runtime processes");
  if (!Array.isArray(original.descendants) || original.descendants.length > 64) throw new MaintenanceError("INVALID_WORKER_PLAN", "The fixed process tree exceeds its bound.");
  const root = parseUpgradeProcessIdentity(original.root), descendants = original.descendants.map(parseUpgradeProcessIdentity);
  if (!["sovereign-desktop-tauri.exe", "SovereignCodeRuntime.exe"].some(name => sameUpgradePath(root.executable, join(installRoot, name))) ||
      descendants.some(item => item.sessionId !== root.sessionId || item.pid === root.pid) ||
      new Set(descendants.map(item => item.pid)).size !== descendants.length) throw new MaintenanceError("INVALID_PROCESS_IDENTITY", "The original tree must belong to the pinned installed shell session.");
  const family = new Map([root, ...descendants].map(item => [item.pid, item]));
  for (const child of descendants) {
    const visited = new Set([child.pid]);
    let current = child;
    while (current.pid !== root.pid) {
      const parent = family.get(current.parentProcessId);
      if (parent === undefined || visited.has(parent.pid) || Date.parse(current.createdAt) < Date.parse(parent.createdAt)) {
        throw new MaintenanceError("INVALID_PROCESS_TREE", "Every fixed child must have an unbroken, ordered ancestry to the original shell.");
      }
      visited.add(parent.pid); current = parent;
    }
  }
  const originalConnector = v.originalConnector === null ? null : parseUpgradeProcessIdentity(v.originalConnector);
  const observedConnector = originalConnector === null ? null : descendants.find(child => child.pid === originalConnector.pid);
  if (originalConnector !== null && (observedConnector === null || observedConnector === undefined ||
      originalConnector.createdAt !== observedConnector.createdAt || originalConnector.sessionId !== observedConnector.sessionId ||
      originalConnector.parentProcessId !== observedConnector.parentProcessId || !sameUpgradePath(originalConnector.executable, observedConnector.executable)))
    throw new MaintenanceError("INVALID_ORIGINAL_CONNECTOR", "The prior official connector must be one exact pinned original descendant.");
  if (originalConnector === null ? v.rollbackSettingsSha256 !== null : typeof v.rollbackSettingsSha256 !== "string" || !HASH.test(v.rollbackSettingsSha256))
    throw new MaintenanceError("INVALID_ROLLBACK_CONNECTION_PIN", "An active prior connection requires the exact rollback startup settings.");
  let watchdog: UpgradeWorkerPlan["watchdog"] = null;
  if (v.watchdog !== null) {
    const w = maintenanceRecord(v.watchdog, ["taskName", "taskPath", "xmlSha256", "enabled", "process"], "Original shell watchdog");
    if (typeof w.taskName !== "string" || !/^Sovereign[A-Za-z0-9_-]{1,128}$/u.test(w.taskName) || w.taskPath !== "\\" ||
        typeof w.xmlSha256 !== "string" || !HASH.test(w.xmlSha256) || typeof w.enabled !== "boolean") throw new MaintenanceError("INVALID_WATCHDOG_PLAN", "The existing watchdog task must be exactly identified.");
    watchdog = { taskName: w.taskName, taskPath: w.taskPath, xmlSha256: w.xmlSha256, enabled: w.enabled,
      process: w.process === null ? null : parseUpgradeProcessIdentity(w.process) };
    if (watchdog.process !== null && watchdog.process.sessionId !== root.sessionId) throw new MaintenanceError("INVALID_WATCHDOG_PLAN", "The existing watchdog belongs to another session.");
  }
  const common = { transactionId: manifest.transactionId, installRoot, userDataPath, imagePlan: v.imagePlan, owner,
    original: { root, descendants }, originalConnector, rollbackSettingsSha256: v.rollbackSettingsSha256 as string | null, watchdog, candidateHealth: health(v.candidateHealth), rollbackHealth: health(v.rollbackHealth), hostTaskReceipt: v.hostTaskReceipt };
  return v2 ? { ...common, schemaVersion: "scr.upgrade-worker-plan/v2", originalHealth: health(v.originalHealth) }
    : { ...common, schemaVersion: "scr.upgrade-worker-plan/v1" };
}
/** Reads local private inputs; no file path or expected digest is accepted by an MCP tool. */
export async function readPinnedUpgradeJson(path: string, expectedSha256: string | null, maxBytes = 262_144): Promise<unknown> {
  const canonical = maintenanceLocalPath(path), before = await lstat(canonical);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size < 1 || before.size > maxBytes ||
      !sameUpgradePath(canonical, await realpath(canonical))) throw new MaintenanceError("UNSAFE_WORKER_INPUT", "The fixed worker input is not a canonical bounded regular file.");
  const handle = await open(canonical, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.nlink !== 1) throw new MaintenanceError("UNSAFE_WORKER_INPUT", "The fixed worker input changed identity.");
    const bytes = await handle.readFile(), after = await handle.stat();
    if (opened.size !== after.size || opened.mtimeMs !== after.mtimeMs || opened.ctimeMs !== after.ctimeMs ||
        (expectedSha256 !== null && (!HASH.test(expectedSha256) || createHash("sha256").update(bytes).digest("hex") !== expectedSha256))) {
      throw new MaintenanceError("WORKER_INPUT_CHANGED", "The fixed worker input no longer matches its locally prepared bytes.");
    }
    return JSON.parse(bytes.toString("utf8"));
  } finally { await handle.close(); }
}
