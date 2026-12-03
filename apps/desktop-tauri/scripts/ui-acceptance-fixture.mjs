import { lstat, mkdir, readFile, readdir, realpath, rmdir, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

export const OWNER_SCHEMA = "scr.tauri-ui-acceptance/v1";
export const FIXTURE_SCHEMA = "scr.tauri-ui-acceptance-fixture/v1";

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

export function containedPath(directory, candidate) {
  const result = resolve(candidate);
  const child = relative(resolve(directory), result);
  requireValue(child !== "" && child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child), "Acceptance path must stay inside its owned run directory.");
  return result;
}

export async function readOwner(directory) {
  const root = resolve(directory);
  const info = await lstat(root);
  requireValue(info.isDirectory() && !info.isSymbolicLink(), "Acceptance run directory must be an ordinary directory.");
  requireValue(resolve(await realpath(root)).toLowerCase() === root.toLowerCase(), "Acceptance run directory cannot traverse a link.");
  const owner = JSON.parse(await readFile(join(root, "ui-acceptance-owner.json"), "utf8"));
  requireValue(owner?.schemaVersion === OWNER_SCHEMA && /^[0-9a-f-]{36}$/iu.test(owner.runId), "Acceptance owner marker is invalid.");
  requireValue(basename(root) === `tauri-ui-${owner.runId}`, "Acceptance run name does not match its owner marker.");
  return owner;
}

async function emptyOwnedDirectory(directory, candidate) {
  const target = containedPath(directory, candidate);
  const parts = relative(resolve(directory), target).split(sep);
  let current = resolve(directory);
  for (const part of parts) {
    current = join(current, part);
    await mkdir(current, { recursive: false }).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
    const info = await lstat(current);
    requireValue(info.isDirectory() && !info.isSymbolicLink(), "Acceptance fixture cannot traverse a link or non-directory.");
  }
  requireValue((await readdir(target)).length === 0, "Acceptance fixture refuses a nonempty runtime or workspace directory.");
  return target;
}

function atTime(milliseconds, action) {
  const OriginalDate = globalThis.Date;
  class FixtureDate extends OriginalDate {
    constructor(...args) { super(...(args.length === 0 ? [milliseconds] : args)); }
    static now() { return milliseconds; }
  }
  globalThis.Date = FixtureDate;
  try { return action(); }
  finally { globalThis.Date = OriginalDate; }
}

/** Runs before the isolated native process starts; never opens an existing DB. */
export async function prepare({ directory, userDataDirectory, workspaceDirectory }) {
  const owner = await readOwner(directory);
  const userData = await emptyOwnedDirectory(directory, userDataDirectory);
  const workspace = await emptyOwnedDirectory(directory, workspaceDirectory);
  requireValue(userData !== workspace, "Acceptance runtime and workspace directories must differ.");
  const databasePath = join(userData, "tasks.sqlite");
  const { TaskRegistry } = await import("../../../packages/control-plane/dist/task-registry.js");
  const archiveRoot = join(workspace, "archive-project");
  await mkdir(archiveRoot, { recursive: false });
  let registry = null;
  const oldAt = Date.now() - 120 * 24 * 60 * 60 * 1_000;
  const running = [], attention = [];
  let history;
  try {
    registry = new TaskRegistry({ databasePath });
    for (let index = 0; index < 25; index += 1) {
      const status = index < 12 ? "running" : index % 2 === 0 ? "waiting-user" : "blocked";
      const task = atTime(oldAt + index * 60_000, () => registry.createTask({
        projectRoot: archiveRoot,
        projectName: "Acceptance archive project",
        title: `Archived ${status} sample ${index + 1}`,
        category: "testing",
        status,
        summary: "An old unfinished sample retained for task discovery verification.",
        currentStep: "No recent Agent activity",
        agentId: `ui-acceptance-archive-${index}`,
        agentName: "Acceptance archive Agent",
      }, "ui-acceptance-fixture", workspace, "agent", `ui-acceptance-archive-session-${index}`));
      (status === "running" ? running : attention).push(task.id);
    }
    history = atTime(oldAt, () => registry.createTask({
      projectRoot: archiveRoot,
      projectName: "Acceptance archive project",
      title: "Completed acceptance history sample",
      category: "testing",
      status: "succeeded",
      summary: "A completed sample for the History navigation path.",
      agentId: "ui-acceptance-history",
      agentName: "Acceptance archive Agent",
    }, "ui-acceptance-fixture", workspace, "agent", "ui-acceptance-history-session"));
  } finally {
    try { registry?.close(); }
    finally { await rmdir(archiveRoot); }
  }
  requireValue(JSON.stringify(await readdir(userData)) === JSON.stringify(["tasks.sqlite"]), "Acceptance registry left an unexpected runtime sidecar.");
  requireValue((await readdir(workspace)).length === 0, "Acceptance workspace must remain empty until native startup.");
  const fixture = {
    schemaVersion: FIXTURE_SCHEMA,
    runId: owner.runId,
    userDataDirectory: userData,
    workspaceDirectory: workspace,
    archiveProjectRoot: archiveRoot,
    archiveProjectId: history.projectId,
    staleRunningTaskIds: running,
    attentionTaskIds: attention,
    historyTaskId: history.id,
    seededTaskCount: running.length + attention.length + 1,
  };
  await writeFile(join(directory, "fixture.json"), `${JSON.stringify(fixture, null, 2)}\n`, { flag: "wx" });
  return fixture;
}

export async function readFixture(directory) {
  const owner = await readOwner(directory);
  const fixture = JSON.parse(await readFile(join(directory, "fixture.json"), "utf8"));
  requireValue(fixture?.schemaVersion === FIXTURE_SCHEMA && fixture.runId === owner.runId, "Acceptance fixture does not belong to this run.");
  for (const key of ["userDataDirectory", "workspaceDirectory", "archiveProjectRoot"]) containedPath(directory, fixture[key]);
  requireValue(fixture.seededTaskCount === 26 && fixture.staleRunningTaskIds?.length === 12 && fixture.attentionTaskIds?.length === 13, "Acceptance fixture inventory is incomplete.");
  return fixture;
}
