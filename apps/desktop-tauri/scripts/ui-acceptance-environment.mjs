import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const ACCEPTANCE_SCHEMA = "scr.tauri-ui-acceptance/v1";
export const ACCEPTANCE_ROOT_ENV = "SCR_UI_ACCEPTANCE_ROOT";
const OWNER_FILE = "ui-acceptance-owner.json";
const STORAGE = Object.freeze({
  SCR_USER_DATA_PATH: "runtime",
  SCR_WORKSPACE_ROOT: "workspace",
  SCR_RUNTIME_CANDIDATE_UPDATE_ROOT: "runtime-updates",
  WEBVIEW2_USER_DATA_FOLDER: "webview",
  APPDATA: "appdata",
  LOCALAPPDATA: "localappdata",
  TEMP: "temp",
  TMP: "temp",
});
const RUN_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

function inside(root, path) {
  const part = relative(root, path);
  return part !== "" && part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part);
}

async function plainPath(path, directory) {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error("Acceptance path is not canonical.");
  for (let current = path; ; current = dirname(current)) {
    const info = await lstat(current);
    if (info.isSymbolicLink()) throw new Error("Acceptance paths cannot contain links.");
    if (current === path && (directory ? !info.isDirectory() : !info.isFile())) {
      throw new Error("Acceptance path has the wrong type.");
    }
    if (dirname(current) === current) break;
  }
}

export async function createAcceptanceRun(parent, debugPort) {
  if (!Number.isInteger(debugPort) || debugPort < 1024 || debugPort > 65535) {
    throw new Error("Acceptance requires a loopback debug port.");
  }
  parent = resolve(parent);
  await plainPath(parent, true);
  const runId = randomUUID();
  const root = join(parent, `tauri-ui-${runId}`);
  await mkdir(root);
  const run = { root, runId, debugPort };
  try {
    await writeFile(join(root, OWNER_FILE), `${JSON.stringify({
      schemaVersion: ACCEPTANCE_SCHEMA, runId, debugPort,
    })}\n`, { flag: "wx" });
    for (const child of new Set(Object.values(STORAGE))) await mkdir(join(root, child));
    return run;
  } catch (error) {
    // This directory was created exclusively above; no caller-supplied cleanup target.
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

export function acceptanceEnvironment(run, inherited = process.env) {
  const environment = {};
  const replaced = new Set([...Object.keys(STORAGE), "NODE_OPTIONS", "NODE_PATH"]);
  for (const [key, value] of Object.entries(inherited)) {
    const upper = key.toUpperCase();
    if (value !== undefined && !upper.startsWith("SCR_") && !upper.startsWith("WEBVIEW2_")
      && !replaced.has(upper)) environment[key] = value;
  }
  for (const [name, child] of Object.entries(STORAGE)) environment[name] = join(run.root, child);
  environment[ACCEPTANCE_ROOT_ENV] = run.root;
  environment.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS =
    `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${run.debugPort}`;
  return environment;
}

export async function verifyOwnedRun(run, { fresh = false } = {}) {
  if (!RUN_ID.test(run.runId) || basename(run.root) !== `tauri-ui-${run.runId}`) {
    throw new Error("Acceptance directory ownership is invalid.");
  }
  await plainPath(run.root, true);
  const marker = join(run.root, OWNER_FILE);
  await plainPath(marker, false);
  const info = await lstat(marker);
  if (info.size > 1024 || info.nlink !== 1) throw new Error("Acceptance marker is invalid.");
  const owner = JSON.parse(await readFile(marker, "utf8"));
  if (!["debugPort,runId,schemaVersion", "debugPort,runId,schemaVersion,taskDatabaseSha256"].includes(Object.keys(owner).sort().join(","))
    || owner.schemaVersion !== ACCEPTANCE_SCHEMA || owner.runId !== run.runId
    || owner.debugPort !== run.debugPort) throw new Error("Acceptance ownership changed.");
  for (const child of new Set(Object.values(STORAGE))) {
    const path = join(run.root, child);
    await plainPath(path, true);
    if (fresh) {
      const entries = await readdir(path);
      if (child === "runtime" && owner.taskDatabaseSha256 !== undefined) {
        if (entries.length !== 1 || entries[0] !== "tasks.sqlite"
          || await taskDatabaseDigest(join(path, "tasks.sqlite")) !== owner.taskDatabaseSha256) {
          throw new Error("Acceptance Task fixture does not match its sealed content.");
        }
      } else if (entries.length !== 0) throw new Error("Acceptance storage must be empty.");
    }
  }
  return owner;
}

async function taskDatabaseDigest(path) {
  await plainPath(path, false);
  const info = await lstat(path);
  if (info.nlink !== 1 || info.size < 16 || info.size > 8 * 1024 * 1024) {
    throw new Error("Acceptance Task fixture has an invalid type or size.");
  }
  const bytes = await readFile(path);
  if (!bytes.subarray(0, 16).equals(Buffer.from("SQLite format 3\0"))) {
    throw new Error("Acceptance Task fixture is not a SQLite database.");
  }
  return createHash("sha256").update(bytes).digest("hex");
}

export async function sealTaskFixture(run) {
  const owner = await verifyOwnedRun(run);
  const entries = await readdir(join(run.root, "runtime"));
  if (entries.length === 0) return;
  if (entries.length !== 1 || entries[0] !== "tasks.sqlite") {
    throw new Error("Acceptance permits only a closed Task database as initial runtime state.");
  }
  owner.taskDatabaseSha256 = await taskDatabaseDigest(join(run.root, "runtime", "tasks.sqlite"));
  await writeFile(join(run.root, OWNER_FILE), `${JSON.stringify(owner)}\n`);
  await verifyOwnedRun(run, { fresh: true });
}

export async function requestAcceptanceStop(run) {
  await verifyOwnedRun(run);
  await writeFile(join(run.root, "stop"), run.runId, { flag: "wx" });
}

async function refuseLinkedTree(root) {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(root, entry.name);
    const info = await lstat(path);
    if (info.isSymbolicLink()) throw new Error("Acceptance cleanup refuses a linked entry.");
    if (info.isDirectory()) await refuseLinkedTree(path);
  }
}

export async function cleanupAcceptanceStorage(run, { processExited, removeRoot = false } = {}) {
  if (processExited !== true) throw new Error("Acceptance process exit must be observed before cleanup.");
  await verifyOwnedRun(run);
  await refuseLinkedTree(run.root);
  if (removeRoot) {
    await rm(run.root, { recursive: true, force: false });
    return;
  }
  for (const child of new Set(Object.values(STORAGE))) {
    await rm(join(run.root, child), { recursive: true, force: false, maxRetries: 4, retryDelay: 100 });
  }
}

export async function verifyAcceptanceExecutable(executable, projectRoot) {
  executable = resolve(executable);
  projectRoot = await realpath(projectRoot);
  await plainPath(executable, false);
  const canonical = await realpath(executable);
  if (!inside(join(projectRoot, "src-tauri", "target"), canonical)
    && !inside(join(projectRoot, "artifacts"), canonical)) {
    throw new Error("Acceptance only launches a build or package in this checkout.");
  }
  if (!/\.exe$/iu.test(canonical)) throw new Error("Acceptance requires the Windows Tauri executable.");
  const info = await lstat(canonical);
  if (info.size < 1024 || info.size > 100 * 1024 * 1024) throw new Error("Acceptance executable size is invalid.");
  const bytes = await readFile(canonical);
  // An old build would ignore the opt-in and might contact the production instance.
  // This is a compatibility check, not a substitute for release provenance checks.
  if (!bytes.includes(Buffer.from(ACCEPTANCE_ROOT_ENV)) || !bytes.includes(Buffer.from(ACCEPTANCE_SCHEMA))) {
    throw new Error("The executable does not contain the isolated acceptance protocol. Rebuild it first.");
  }
  return { executable: canonical, sha256: createHash("sha256").update(bytes).digest("hex") };
}

export function verifyAcceptanceReadiness(run, report, processId) {
  const evidence = report?.uiAcceptance;
  const processes = report?.resources?.processes;
  return report?.ok === true && report?.uiReady === true
    && report?.state?.phase === "running"
    && Array.isArray(processes)
    && processes.some((entry) => entry.role === "desktop-main" && entry.processId === processId)
    && processes.some((entry) => entry.role === "runtime-host" && Number.isInteger(entry.processId) && entry.processId > 0)
    && evidence?.schemaVersion === ACCEPTANCE_SCHEMA
    && evidence?.runId === run.runId && evidence?.processId === processId
    && evidence?.guardianEnabled === false && evidence?.singleInstanceEnabled === false
    && evidence?.registeredConnectionOwner === false && evidence?.systemAutostartAvailable === false
    && evidence?.runtimeDataDirectory === join(run.root, "runtime")
    && evidence?.webviewDataDirectory === join(run.root, "webview")
    && evidence?.runtimeUpdateDirectory === join(run.root, "runtime-updates")
    && evidence?.workspaceDirectory === join(run.root, "workspace")
    && evidence?.debuggerAddress === `127.0.0.1:${run.debugPort}`;
}
