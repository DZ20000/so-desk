// Fixed, locally authorized installation images. No process control or remote entry point.
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, open, realpath, unlink } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, resolve } from "node:path";

export const IMAGE_COMPONENTS = Object.freeze([
  "sovereign-desktop-tauri.exe", "runtime-host.cjs", "native/bin/SovereignNativeAgent.exe",
  "node/node.exe", "host-guardian.mjs", "shell-watchdog.mjs", "runtime-manifest.json", "renderer-trusted-keys.json",
]);
const SHELL_COMPONENTS = ["sovereign-desktop-tauri.exe", "SovereignCodeRuntime.exe"];
const REQUIRED_RESOURCES = IMAGE_COMPONENTS.filter(path => path !== "sovereign-desktop-tauri.exe");
const OPTIONAL_COMPONENTS = ["maintenance-owner.mjs", "native/bin/SovereignElevationBroker.exe", "upgrade-host.cjs", "upgrade-worker.cjs", "maintenance-task-action.ps1", "maintenance-task-launcher.cs"];
const HASH = /^[a-f0-9]{64}$/u;
export function requireImage(condition, code) {
  if (!condition) throw Object.assign(new Error(code), { code });
}
const same = (a, b) => process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
function exact(value, keys) {
  requireImage(value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)), "INVALID_IMAGE_PLAN");
  return value;
}
function canonical(value) {
  return JSON.stringify(Array.isArray(value) ? value.map(item => JSON.parse(canonical(item))) :
    value !== null && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map(key => [key, JSON.parse(canonical(value[key]))])) : value);
}
export function imagePin(image) {
  return { releaseId: image.releaseId, manifestSha256: createHash("sha256").update(canonical(parseImage(image))).digest("hex") };
}
function parseImage(value) {
  const image = exact(value, ["releaseId", "files"]);
  requireImage(typeof image.releaseId === "string" && /^[a-z0-9][a-z0-9._-]{0,127}$/u.test(image.releaseId) &&
    Array.isArray(image.files) && image.files.length >= IMAGE_COMPONENTS.length &&
    image.files.length <= IMAGE_COMPONENTS.length + OPTIONAL_COMPONENTS.length, "INVALID_IMAGE_PLAN");
  const names = new Set();
  const files = image.files.map(input => {
    const f = exact(input, ["path", "sha256", "bytes"]);
    requireImage([...IMAGE_COMPONENTS, ...OPTIONAL_COMPONENTS, "SovereignCodeRuntime.exe"].includes(f.path) && !names.has(f.path) &&
      typeof f.sha256 === "string" && HASH.test(f.sha256) && Number.isSafeInteger(f.bytes) && f.bytes > 0 && f.bytes <= 2_147_483_647, "INVALID_IMAGE_PLAN");
    names.add(f.path); return { path: f.path, sha256: f.sha256, bytes: f.bytes };
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  requireImage(REQUIRED_RESOURCES.every(path => names.has(path)) && SHELL_COMPONENTS.filter(path => names.has(path)).length === 1 && files.reduce((sum, f) => sum + f.bytes, 0) <= 4_294_967_295, "INVALID_IMAGE_PLAN");
  return { releaseId: image.releaseId, files };
}
export function imageShellPath(image) {
  const shell = parseImage(image).files.filter(file => SHELL_COMPONENTS.includes(file.path));
  requireImage(shell.length === 1, "INVALID_IMAGE_SHELL");
  return shell[0].path;
}
export function parseImagePlan(value) {
  const v2 = value?.schemaVersion === "scr.fixed-maintenance-image/v2";
  const p = exact(value, ["schemaVersion", "transactionId", "candidate", "rollback", ...(v2 ? ["original"] : [])]);
  requireImage((v2 || p.schemaVersion === "scr.fixed-maintenance-image/v1") &&
    typeof p.transactionId === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(p.transactionId), "INVALID_IMAGE_PLAN");
  const candidate = parseImage(p.candidate), rollback = parseImage(p.rollback), original = v2 ? parseImage(p.original) : rollback;
  requireImage(candidate.releaseId !== rollback.releaseId && candidate.releaseId !== original.releaseId &&
    imageShellPath(candidate) === imageShellPath(rollback) && imageShellPath(candidate) === imageShellPath(original) &&
    original.files.every(old => candidate.files.some(next => next.path === old.path)), "INVALID_IMAGE_PLAN");
  requireImage(candidate.files.some(next => original.files.find(old => old.path === next.path)?.sha256 !== next.sha256), "INVALID_IMAGE_PLAN");
  return { schemaVersion: p.schemaVersion, transactionId: p.transactionId, candidate, rollback, ...(v2 ? { original } : {}) };
}
export async function plainImageDirectory(path) {
  requireImage(typeof path === "string" && isAbsolute(path) && !/[\0\r\n]/u.test(path) &&
    !path.startsWith("\\\\") && !path.startsWith("//"), "UNSAFE_IMAGE_PATH");
  const info = await lstat(path);
  requireImage(info.isDirectory() && !info.isSymbolicLink() && same(path, await realpath(path)), "UNSAFE_IMAGE_PATH");
}
export async function imageFile(path) {
  const before = await lstat(path).catch(error => { if (error.code === "ENOENT") return null; throw error; });
  if (before === null) return null;
  requireImage(before.isFile() && !before.isSymbolicLink() && before.nlink === 1 && before.size <= 2_147_483_647 &&
    same(path, await realpath(path)), "UNSAFE_IMAGE_PATH");
  await plainImageDirectory(dirname(path));
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await file.stat();
    requireImage(opened.ino === before.ino && opened.dev === before.dev && opened.nlink === 1, "IMAGE_CHANGED_DURING_READ");
    const hash = createHash("sha256"), buffer = Buffer.alloc(128 * 1024);
    let size = 0;
    for (;;) { const { bytesRead } = await file.read(buffer, 0, buffer.length, null); if (bytesRead === 0) break; size += bytesRead; hash.update(buffer.subarray(0, bytesRead)); }
    const after = await file.stat();
    requireImage(size === before.size && after.size === opened.size && after.mtimeMs === opened.mtimeMs && after.ctimeMs === opened.ctimeMs, "IMAGE_CHANGED_DURING_READ");
    return { sha256: hash.digest("hex"), bytes: size };
  } finally { await file.close(); }
}
function matches(observed, expected) {
  return expected === null ? observed === null : observed?.sha256 === expected.sha256 && observed.bytes === expected.bytes;
}
async function directoryFor(path) {
  let parent = dirname(path);
  const missing = [];
  for (;;) {
    try { await plainImageDirectory(parent); break; }
    catch (error) { if (error.code !== "ENOENT") throw error; missing.unshift(parent); parent = dirname(parent); }
  }
  for (const part of missing) { await mkdir(part); await plainImageDirectory(part); }
}
async function copyPinned(source, target, expected) {
  requireImage(matches(await imageFile(source), expected), "IMAGE_SOURCE_MISMATCH");
  await directoryFor(target);
  const present = await imageFile(target);
  if (present !== null) { requireImage(matches(present, expected), "IMAGE_STAGE_MISMATCH"); return; }
  await copyFile(source, target, constants.COPYFILE_EXCL);
  const durable = await open(target, constants.O_RDWR); try { await durable.sync(); } finally { await durable.close(); }
  requireImage(matches(await imageFile(target), expected), "IMAGE_STAGE_MISMATCH");
}
export function createImageTransaction({ installRoot, stateDirectory, plan: input, atomicReplace, moveFile, record }) {
  const plan = parseImagePlan(input), stageRoot = join(installRoot, ".maintenance-" + plan.transactionId);
  requireImage(plan.schemaVersion === "scr.fixed-maintenance-image/v2", "LEGACY_TRANSACTION_READ_ONLY");
  const old = new Map(plan.original.files.map(file => [file.path, file]));
  const next = new Map(plan.candidate.files.map(file => [file.path, file]));
  const recovery = new Map(plan.rollback.files.map(file => [file.path, file]));
  const paths = [...new Set([...old.keys(), ...next.keys(), ...recovery.keys()])].sort();
  const component = (root, path) => join(root, ...path.split("/"));
  const rollbackRoot = join(stateDirectory, "rollback"), backupRoot = join(stateDirectory, "backup");
  async function verify(image, root, rejectAdditional = false) {
    await plainImageDirectory(root);
    for (const file of image.files) requireImage(matches(await imageFile(component(root, file.path)), file), "IMAGE_VERIFICATION_MISMATCH");
    if (rejectAdditional) {
      const expected = new Set(image.files.map(file => file.path));
      for (const path of paths) if (!expected.has(path)) requireImage(await imageFile(component(root, path)) === null, "UNEXPECTED_NEW_COMPONENT");
    }
  }
  const known = (value, path) => value === null ||
    [old.get(path), next.get(path), recovery.get(path)].some(pin => pin !== undefined && matches(value, pin));
  async function restorePinned(role) {
    await verify(plan.original, backupRoot, true);
    if (role === "rollback") await verify(plan.rollback, rollbackRoot, true);
    const selected = role === "original" ? plan.original : plan.rollback;
    const desiredFiles = role === "original" ? old : recovery;
    const sourceRoot = role === "original" ? backupRoot : rollbackRoot;
    // Only fixed original/candidate/recovery bytes may be replaced. User data
    // is outside this component inventory and is never copied or restored.
    for (const path of paths) requireImage(known(await imageFile(component(installRoot, path)), path), "UNKNOWN_INSTALLED_COMPONENT");
    for (const path of [...paths].reverse()) {
      const desired = desiredFiles.get(path) ?? null, target = component(installRoot, path), value = await imageFile(target);
      requireImage(known(value, path), "UNKNOWN_INSTALLED_COMPONENT");
      if (matches(value, desired)) continue;
      try { await record("restore-intent", { component: path, role }); } catch { /* Fixed recovery remains available if diagnostics fail. */ }
      if (desired === null) {
        requireImage(matches(await imageFile(target), value), "IMAGE_RESTORE_PRECONDITION_CHANGED");
        await unlink(target);
      } else {
        let staged = component(join(stageRoot, role), path);
        const reserved = await imageFile(staged);
        if (reserved === null) {
          staged = join(stageRoot, "restore-" + randomUUID() + ".bin");
          await copyPinned(component(sourceRoot, path), staged, desired);
        } else requireImage(matches(reserved, desired), "ROLLBACK_STAGE_MISMATCH");
        await directoryFor(target);
        requireImage(matches(await imageFile(target), value), "IMAGE_RESTORE_PRECONDITION_CHANGED");
        if (value === null) await moveFile(staged, target);
        else await atomicReplace(target, staged, join(stageRoot, "rejected-" + randomUUID() + ".bak"));
      }
      requireImage(matches(await imageFile(target), desired), "IMAGE_ROLLBACK_MISMATCH");
      try { await record("restored", { component: path, role }); } catch { /* The fixed selected image remains authoritative. */ }
    }
    await verify(selected, installRoot, true);
    return imagePin(selected);
  }
  return {
    plan,
    async prepare() {
      await plainImageDirectory(installRoot); await plainImageDirectory(stateDirectory);
      await verify(plan.candidate, join(stateDirectory, "candidate"), true);
      // A compatible rollback is a separately prepared, fully pinned image.
      // The original backup may be selected only before any candidate launch authorization.
      await verify(plan.rollback, rollbackRoot, true);
      await verify(plan.original, installRoot, true);
      await directoryFor(join(stageRoot, "placeholder"));
      for (const file of plan.candidate.files) await copyPinned(component(join(stateDirectory, "candidate"), file.path), component(join(stageRoot, "candidate"), file.path), file);
      for (const file of plan.original.files) await copyPinned(component(installRoot, file.path), component(backupRoot, file.path), file);
      for (const file of plan.rollback.files) if (!matches(file, next.get(file.path) ?? null)) {
        await copyPinned(component(rollbackRoot, file.path), component(join(stageRoot, "rollback"), file.path), file);
      }
      await verify(plan.original, backupRoot, true);
      await verify(plan.rollback, rollbackRoot, true);
      await verify(plan.original, installRoot, true);
      await record("backup-verified", { original: imagePin(plan.original), rollback: imagePin(plan.rollback), candidate: imagePin(plan.candidate) });
    },
    async switchImage() {
      await verify(plan.original, backupRoot, true);
      await verify(plan.rollback, rollbackRoot, true);
      for (const file of plan.candidate.files) {
        const previous = old.get(file.path) ?? null, target = component(installRoot, file.path);
        requireImage(matches(await imageFile(target), previous), "IMAGE_REPLACE_PRECONDITION_CHANGED");
        if (matches(previous, file)) continue;
        const staged = component(join(stageRoot, "candidate"), file.path);
        requireImage(matches(await imageFile(staged), file), "IMAGE_STAGE_MISMATCH");
        await record("replace-intent", { component: file.path });
        await directoryFor(target);
        requireImage(matches(await imageFile(target), previous), "IMAGE_REPLACE_PRECONDITION_CHANGED");
        if (previous === null) await moveFile(staged, target);
        else await atomicReplace(target, staged, join(stageRoot, "atomic-" + randomUUID() + ".bak"));
        requireImage(matches(await imageFile(target), file), "IMAGE_REPLACE_MISMATCH");
        await record("replaced", { component: file.path });
      }
      await verify(plan.candidate, installRoot, true);
      return imagePin(plan.candidate);
    },
    restoreImage: () => restorePinned("rollback"),
    restoreOriginal: () => restorePinned("original"),
    async verifyOriginal() { await verify(plan.original, installRoot, true); return imagePin(plan.original); },
    async verifyCandidate() { await verify(plan.candidate, installRoot, true); return imagePin(plan.candidate); },
    async verifyRollback() { await verify(plan.rollback, installRoot, true); return imagePin(plan.rollback); },
  };
}
