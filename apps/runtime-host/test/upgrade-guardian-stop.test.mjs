import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { captureProcessIdentity, captureProcessTree, stopExactProcessTree } from "../src/upgrade-windows-process.mjs";

const windows = { skip: process.platform !== "win32", timeout: 300_000 };
const guardianScript = fileURLToPath(new URL("../../desktop-tauri/host-guardian.mjs", import.meta.url));
const parentSource = `
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
const c = JSON.parse(await readFile(process.argv[2], "utf8"));
await writeFile(c.control, JSON.stringify({
  schemaVersion: "scr.host-guardian-control/v1", token: c.token,
  intent: "restart", restartRequestId: c.token, parentPid: process.pid
}));
const guardian = spawn(process.execPath, [
  c.guardianScript, "--parent-pid", String(process.pid), "--shell", process.execPath,
  "--control", c.control, "--history", c.history, "--incident", c.incident,
  "--token", c.token, "--restart-delays-ms", "50",
  "--restart-arg", c.target, "--restart-arg", c.marker, "--restart-arg", c.token
], { detached: true, stdio: "ignore", windowsHide: true });
guardian.unref();
await writeFile(c.ready, JSON.stringify({ parentPid: process.pid, guardianPid: guardian.pid }));
setTimeout(() => {}, 180000);
`;
const targetSource = `
import { writeFile } from "node:fs/promises";
await writeFile(process.argv[2], JSON.stringify({
  pid: process.pid, parentPid: process.ppid, token: process.argv[3], startedAt: new Date().toISOString()
}), { flag: "wx" });
setTimeout(() => {}, 60000);
`;

async function jsonOrAbsent(path) {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) { if (error.code === "ENOENT" || error instanceof SyntaxError) return null; throw error; }
}
async function waitForValue(read, label, timeoutMs = 48_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(25);
  }
  assert.fail("Timed out waiting for the owned fixture's " + label);
}
function sameIdentity(a, b) {
  return a !== null && a.pid === b.pid && a.createdAt === b.createdAt &&
    a.parentProcessId === b.parentProcessId && a.sessionId === b.sessionId &&
    resolve(a.executable).toLowerCase() === resolve(b.executable).toLowerCase();
}
async function stopIfStillOwned(pin) {
  if (pin && sameIdentity(await captureProcessIdentity(pin.pid), pin))
    await stopExactProcessTree({ root: pin });
}

async function makeFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "scr-guardian-stop-"));
  const profile = join(directory, "profile"), state = join(profile, "host-guardian");
  await mkdir(state, { recursive: true });
  const token = randomBytes(32).toString("hex");
  const config = {
    guardianScript, token, control: join(state, "control.json"), history: join(state, "history.json"),
    incident: join(state, "incident.json"), target: join(directory, "replacement.mjs"),
    marker: join(directory, "replacement.json"), ready: join(directory, "ready.json"),
  };
  const parent = join(directory, "parent.mjs"), configPath = join(directory, "config.json");
  await writeFile(parent, parentSource);
  await writeFile(config.target, targetSource);
  await writeFile(configPath, JSON.stringify(config));
  const environment = { ...process.env };
  // The real guardian must be allowed to restart our isolated harmless target.
  // No maintenance marker is created; preflight observation cannot mask the race.
  delete environment.SCR_UPDATE_PREFLIGHT;
  const child = spawn(process.execPath, [parent, configPath], {
    env: environment, stdio: "ignore", windowsHide: true,
  });
  const exited = once(child, "exit");
  const fixture = { directory, config, child, exited, root: null, guardian: null, tree: null, replacement: null };
  t.after(async () => {
    // Stop the actual restarter first even when a test fails, then its monitored parent.
    // These identities come only from our child and fresh private fixture receipts.
    const ready = await jsonOrAbsent(config.ready);
    if (!fixture.guardian && ready?.parentPid === child.pid) {
      const observed = await captureProcessIdentity(ready.guardianPid);
      if (observed?.parentProcessId === child.pid &&
          resolve(observed.executable).toLowerCase() === resolve(process.execPath).toLowerCase()) fixture.guardian = observed;
    }
    await stopIfStillOwned(fixture.guardian);
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    // In the positive control the guardian has already exited after starting its child.
    const replacement = await jsonOrAbsent(config.marker);
    if (replacement && replacement.token === token && replacement.parentPid === ready?.guardianPid) {
      const observed = await captureProcessIdentity(replacement.pid);
      if (observed?.parentProcessId === replacement.parentPid &&
          resolve(observed.executable).toLowerCase() === resolve(process.execPath).toLowerCase() &&
          Math.abs(Date.parse(observed.createdAt) - Date.parse(replacement.startedAt)) < 10_000) {
        fixture.replacement = observed;
      }
    }
    await stopIfStillOwned(fixture.replacement);
    if (fixture.tree) {
      // The original tree includes any harmless console children, never a name match.
      for (const identity of [...fixture.tree.knownDescendants].reverse()) await stopIfStillOwned(identity);
      await stopIfStillOwned(fixture.tree.root);
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  });
  const ready = await waitForValue(() => jsonOrAbsent(config.ready), "guardian PID");
  assert.equal(ready.parentPid, child.pid);
  await waitForValue(async () => {
    const value = await jsonOrAbsent(config.control);
    return value?.guardianObservedRequestId === token &&
      value.guardianProcessId === ready.guardianPid ? value : null;
  }, "real guardian acknowledgement");
  fixture.root = await captureProcessIdentity(child.pid);
  fixture.tree = await captureProcessTree(fixture.root);
  fixture.guardian = fixture.tree.knownDescendants.find(value => value.pid === ready.guardianPid);
  assert.ok(fixture.guardian, "The actual restarting guardian is an authorized descendant of the monitored parent.");
  assert.equal(fixture.guardian.parentProcessId, fixture.root.pid);
  assert.equal(await jsonOrAbsent(config.marker), null);
  return fixture;
}

test("positive control: stopping only the monitored parent lets the real guardian restart a harmless replacement", windows, async t => {
  const fixture = await makeFixture(t);
  const result = await stopExactProcessTree({ root: fixture.root });
  assert.equal(result.allRequestedExited, true);
  await fixture.exited;
  const marker = await waitForValue(() => jsonOrAbsent(fixture.config.marker), "actual replacement process");
  assert.equal(marker.token, fixture.config.token);
  assert.equal(marker.parentPid, fixture.guardian.pid);
  fixture.replacement = await captureProcessIdentity(marker.pid);
  assert.ok(fixture.replacement, "The replacement is a running process, not only a log claim.");
  assert.equal(fixture.replacement.parentProcessId, fixture.guardian.pid);
  const incident = await waitForValue(() => jsonOrAbsent(fixture.config.incident), "guardian restart receipt");
  assert.equal(incident.outcome, "restarted");
  assert.equal(incident.restartedProcessId, fixture.replacement.pid);
});

test("one held-handle tree stop closes the real guardian before its parent and prevents resurrection", windows, async t => {
  const fixture = await makeFixture(t);
  // Input order carries no stopping authority; the root must remain alive until all
  // supplied descendants have actually signaled exit.
  const tree = { ...fixture.tree, knownDescendants: [...fixture.tree.knownDescendants].reverse() };
  const result = await stopExactProcessTree(tree);
  assert.equal(result.allRequestedExited, true);
  assert.deepEqual(new Set(result.processes.map(value => value.identity.pid)),
    new Set([tree.root.pid, ...tree.knownDescendants.map(value => value.pid)]));
  assert.ok(result.processes.every(value => value.observation === "owned-handle-signaled"));
  assert.equal(result.processes.at(-1).identity.pid, tree.root.pid, "The root's exit follows every descendant's actual exit.");
  await fixture.exited;
  await delay(1_250); // Exceeds the real guardian's 1 s poll plus configured 50 ms restart delay.
  assert.equal(await jsonOrAbsent(fixture.config.marker), null, "No replacement was started.");
  assert.equal(await jsonOrAbsent(fixture.config.incident), null, "The guardian never observed a parent-death restart window.");
  assert.equal(await captureProcessIdentity(fixture.guardian.pid), null);
});
