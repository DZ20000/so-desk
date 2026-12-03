import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import {
  assertRestartTargetUnchanged,
  listRestartProcesses,
  selectRestartTarget,
  waitForTreeExit,
  trackRestartTree,
} from "./restart-portable.mjs";

function processRecord(ProcessId, ParentProcessId = 0, extra = {}) {
  return {
    ProcessId, ParentProcessId, SessionId: 2, Name: "node.exe",
    StartedAt: `2026-09-22T01:00:${String(ProcessId).padStart(2, "0")}.000000Z`,
    ExecutablePath: "C:\\SO\\node.exe", ...extra,
  };
}

const shell = processRecord(10, 0, { Name: "sovereign-desktop-tauri.exe", ExecutablePath: "C:\\Installed\\sovereign-desktop-tauri.exe" });
const installed = [{ executable: shell.ExecutablePath, version: "0.1.0" }];
const snapshot = (processes) => ({ sessionId: 2, processes });

test("ordinary restart preserves the running version and uses installed SO when closed", () => {
  const otherSession = { ...shell, ProcessId: 9, SessionId: 3 };
  assert.equal(selectRestartTarget(snapshot([shell, otherSession]), []).executable, shell.ExecutablePath);
  assert.equal(selectRestartTarget(snapshot([otherSession]), installed).mode, "installed");
  const portable = { executable: "C:\\Portable\\SovereignCodeRuntime.exe" };
  assert.equal(selectRestartTarget(snapshot([shell]), installed, portable).executable, portable.executable);
  assert.throws(() => selectRestartTarget(snapshot([]), []), /No running or installed/);
  assert.throws(() => selectRestartTarget(snapshot([]), [...installed, { executable: "C:\\Other\\SO.exe" }]), /Several Sovereign installations/);
  assert.throws(() => selectRestartTarget(snapshot([shell, { ...shell, ProcessId: 12 }]), installed), /Several Sovereign instances/);
  assert.throws(() => selectRestartTarget(snapshot([{ ...shell, ExecutablePath: null }]), installed), /Cannot identify/);
});

test("restart tracking follows only the selected session tree, rejects recycled PIDs, and retains orphans", () => {
  const child = processRecord(12, shell.ProcessId);
  const grandchild = processRecord(14, child.ProcessId);
  const unrelated = processRecord(15, 0);
  const foreign = processRecord(16, shell.ProcessId, { SessionId: 3 });
  const older = processRecord(8, shell.ProcessId);
  const tree = trackRestartTree(snapshot([grandchild, child, unrelated, foreign, older, shell]), [shell]);
  assert.deepEqual(tree.map((item) => item.ProcessId).sort(), [10, 12, 14]);
  const recycled = { ...shell, StartedAt: "2026-09-22T02:00:00.000000Z" };
  const unrelatedChild = processRecord(17, shell.ProcessId);
  assert.deepEqual(trackRestartTree(snapshot([recycled, child, grandchild, unrelatedChild]), tree).map((item) => item.ProcessId).sort(), [12, 14]);
});

test("restart refuses an instance that appeared, exited, or changed during preparation", () => {
  const target = selectRestartTarget(snapshot([shell]), installed);
  assert.doesNotThrow(() => assertRestartTargetUnchanged(snapshot([shell]), target));
  assert.throws(() => assertRestartTargetUnchanged(snapshot([]), target), /changed while preparing/);
  assert.throws(() => assertRestartTargetUnchanged(snapshot([{ ...shell, StartedAt: "new" }]), target), /changed while preparing/);
  assert.throws(() => assertRestartTargetUnchanged(snapshot([shell]), { shell: null }), /changed while preparing/);
});

test("Windows exit waiting leaves both an unfinished owner and an unrelated process alive", {
  skip: process.platform !== "win32", timeout: 120_000,
}, async () => {
  const start = () => spawn(process.execPath, ["-e", "process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"],
    { windowsHide: true, stdio: ["pipe", "ignore", "ignore"] });
  const target = start(), untouched = start();
  try {
    await Promise.all([once(target, "spawn"), once(untouched, "spawn")]);
    const record = listRestartProcesses().processes.find(item => item.ProcessId === target.pid);
    assert.ok(record, "owned fixture must be observable");
    const waiting = await waitForTreeExit([record], 100);
    assert.ok(waiting.processes.some(item => item.ProcessId === target.pid));
    assert.ok(waiting.processes.every(item => item.ProcessId !== untouched.pid));
    assert.doesNotThrow(() => process.kill(target.pid, 0), "expiry must not terminate the owner");
    assert.doesNotThrow(() => process.kill(untouched.pid, 0), "unrelated fixture must remain alive");
    const ended = once(target, "exit");
    target.stdin.end();
    await ended;
    assert.equal((await waitForTreeExit(waiting.processes, 3_000)).processes.length, 0);
  } finally {
    for (const child of [target, untouched]) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const ended = once(child, "exit"); child.stdin.end(); await ended;
    }
  }
});
