import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { startNativeWindowReader } from "./ui-acceptance-native-window.mjs";
import { observeDriverProcess } from "./ui-acceptance-driver-transport.mjs";
import { stopOwnedAcceptanceChild } from "./ui-acceptance-child-lifecycle.mjs";

const windowsOnly = { skip: process.platform !== "win32", timeout: 45_000 };
const fixtureScript = "\n$ErrorActionPreference='Stop'\nImport-Module (Join-Path $PSHOME 'Modules\\CimCmdlets\\CimCmdlets.psd1')\nAdd-Type -TypeDefinition @'\nusing System;\nusing System.Runtime.InteropServices;\npublic static class HiddenNativeReaderFixture {\n [DllImport(\"user32.dll\",CharSet=CharSet.Unicode)] public static extern IntPtr CreateWindowEx(uint ex,string cls,string title,uint style,int x,int y,int w,int h,IntPtr parent,IntPtr menu,IntPtr instance,IntPtr param);\n [DllImport(\"user32.dll\")] public static extern bool DestroyWindow(IntPtr window);\n [DllImport(\"user32.dll\")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);\n}\n'@\n$previous=[HiddenNativeReaderFixture]::SetThreadDpiAwarenessContext([IntPtr]::new(-4))\nif($previous-eq[IntPtr]::Zero){throw 'Fixture DPI unavailable'}\n$window=[HiddenNativeReaderFixture]::CreateWindowEx(0x08000080,'STATIC','',[uint32]2147483648,0,0,320,240,[IntPtr]::Zero,[IntPtr]::Zero,[IntPtr]::Zero,[IntPtr]::Zero)\nif($window-eq[IntPtr]::Zero){throw 'Hidden fixture unavailable'}\ntry{\n $identity=Get-CimInstance Win32_Process -Filter \"ProcessId=$PID\" -Property CreationDate,ExecutablePath\n [Console]::Out.WriteLine((@{processId=$PID;windowId=$window.ToInt64();startedAt=$identity.CreationDate.ToUniversalTime().ToString('o');executable=$identity.ExecutablePath}|ConvertTo-Json -Compress))\n [Console]::Out.Flush()\n [void][Console]::In.ReadLine()\n}finally{\n if(-not[HiddenNativeReaderFixture]::DestroyWindow($window)){throw 'Fixture cleanup failed'}\n if([HiddenNativeReaderFixture]::SetThreadDpiAwarenessContext($previous)-eq[IntPtr]::Zero){throw 'Fixture DPI cleanup failed'}\n}\n";

async function hiddenWindow(context) {
  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== "psmodulepath")),
    PSModulePath: join(powershell, "..", "Modules") };
  const child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-Command", fixtureScript],
    { env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const readLifecycle = observeDriverProcess(child);
  child.stdin.on("error", () => {});
  const lines = createInterface({ input: child.stdout });
  let shutdown;
  const close = () => shutdown ??= (async () => {
    lines.close(); child.stdin.end("\n");
    const result = await stopOwnedAcceptanceChild(child, readLifecycle, { graceMs: 1000 });
    assert.equal(result.exited, true);
    assert.equal(result.after.exitCode, 0);
    return result;
  })();
  context.after(close);
  const [line] = await once(lines, "line", { signal: AbortSignal.timeout(15_000) });
  const identity = JSON.parse(line);
  assert.equal(identity.processId, child.pid);
  assert.ok(Number.isSafeInteger(identity.windowId));
  return { identity, child, readLifecycle, close };
}

test("native reader validates its process identity before launching any child", async () => {
  for (const [pid, expected] of [
    [0, {}], [1, { startedAt: "private", executable: "private" }],
    [1, { startedAt: "2000-01-01T00:00:00.0000000Z", executable: "relative.exe" }],
  ]) await assert.rejects(startNativeWindowReader(pid, expected, {}), /Invalid native reader process identity/u);
});

test("Windows warm native reader measures the same hidden window with fresh identity checks and no activation", windowsOnly, async context => {
  const fixture = await hiddenWindow(context);
  const started = performance.now();
  const reader = await startNativeWindowReader(fixture.identity.processId, fixture.identity, process.env);
  context.after(() => reader.close());
  const startupMs = Math.round(performance.now() - started), helperId = reader.diagnostics().helper.processId;
  const durations = [];
  for (let index = 0; index < 3; index += 1) {
    const before = performance.now();
    const actual = await reader.read(fixture.identity.windowId);
    durations.push(Math.round(performance.now() - before));
    assert.equal(actual.visible, false);
    assert.equal(actual.processId, fixture.identity.processId);
    assert.equal(actual.windowId, fixture.identity.windowId);
    assert.deepEqual(actual.physicalClientBounds, { x: 0, y: 0, width: 320, height: 240 });
    assert.equal(reader.diagnostics().helper.processId, helperId);
  }
  assert.equal(reader.diagnostics().queries, 3);
  assert.equal(reader.diagnostics().queryTimeoutMs, 8000);
  const stopped = await reader.close();
  assert.equal(stopped.exited, true);
  assert.equal(stopped.terminateRequested, false);
  await assert.rejects(reader.read(fixture.identity.windowId), /could not be verified/u);
  assert.equal(fixture.readLifecycle().exitObserved, false);
  context.diagnostic("Hidden fixture: startup " + startupMs + " ms; warm reads " + durations.join(", ") + " ms; helper " + helperId + " exited.");
});

test("Windows warm native reader refuses changed creation time and executable and proves failed helpers exited", windowsOnly, async context => {
  const fixture = await hiddenWindow(context);
  for (const changed of [
    { ...fixture.identity, startedAt: "2000-01-01T00:00:00.0000000Z" },
    { ...fixture.identity, executable: fixture.identity.executable + ".not-the-owner" },
  ]) await assert.rejects(startNativeWindowReader(fixture.identity.processId, changed, process.env), error => {
    assert.equal(error.reason, "identity-mismatch");
    assert.equal(error.probePhase, "identity");
    assert.equal(error.childExitObservation.exited, true);
    assert.equal(JSON.stringify(error).includes(".not-the-owner"), false);
    return true;
  });
  assert.equal(fixture.readLifecycle().exitObserved, false);
});

test("Windows warm native reader rejects foreign HWND and a formerly owned process after it exits", windowsOnly, async context => {
  const fixture = await hiddenWindow(context);
  const reader = await startNativeWindowReader(fixture.identity.processId, fixture.identity, process.env);
  context.after(() => reader.close());
  await assert.rejects(reader.read(Number.MAX_SAFE_INTEGER), error => {
    assert.equal(error.probePhase, "win32-read");
    assert.match(error.code, /^NATIVE_WINDOW_PROBE_/u);
    return true;
  });
  assert.equal((await reader.close()).exited, true);
  const next = await startNativeWindowReader(fixture.identity.processId, fixture.identity, process.env);
  context.after(() => next.close());
  await fixture.close();
  await assert.rejects(next.read(fixture.identity.windowId), error => {
    assert.equal(error.reason, "identity-mismatch");
    assert.equal(error.probePhase, "query-identity");
    return true;
  });
  assert.equal((await next.close()).exited, true);
});

test("owned child shutdown accepts observed exit independently of stdio close", async () => {
  const state = { processId: 41, parentProcessId: process.pid, spawnObserved: true, exitObserved: true,
    closed: false, exitCode: 0, signal: null, launchErrorCode: null };
  const result = await stopOwnedAcceptanceChild({ kill() { throw Error("Must not signal an exited process"); } }, () => state);
  assert.equal(result.exited, true);
  assert.equal(result.terminateRequested, false);
  assert.equal(result.after.closed, false);
});

test("owned child shutdown preserves a failed termination as unverified exit evidence", async () => {
  let requests = 0;
  const state = { processId: 42, parentProcessId: process.pid, spawnObserved: true, exitObserved: false,
    closed: false, exitCode: null, signal: null, launchErrorCode: null };
  await assert.rejects(stopOwnedAcceptanceChild({ kill() { requests += 1; return false; } }, () => state, { timeoutMs: 40 }), error => {
    assert.equal(error.code, "ACCEPTANCE_CHILD_EXIT_UNVERIFIED");
    assert.equal(error.childExitObservation.exited, false);
    assert.equal(error.childExitObservation.terminateAccepted, false);
    return true;
  });
  assert.equal(requests, 1);
});

test("owned child shutdown terminates only its captured live child and records actual exit", { timeout: 10_000 }, async context => {
  const children = [];
  for (let index = 0; index < 2; index += 1) {
    const child = spawn(process.execPath, ["-e", "process.stdin.resume();"], { windowsHide: true, stdio: ["pipe", "ignore", "ignore"] });
    const readLifecycle = observeDriverProcess(child);
    child.stdin.on("error", () => {});
    children.push({ child, readLifecycle });
    context.after(async () => {
      child.stdin.end();
      await stopOwnedAcceptanceChild(child, readLifecycle, { graceMs: 1000 });
    });
    await once(child, "spawn");
  }
  const stopped = await stopOwnedAcceptanceChild(children[0].child, children[0].readLifecycle);
  assert.equal(stopped.exited, true);
  assert.equal(stopped.terminateRequested, true);
  assert.equal(stopped.terminateAccepted, true);
  assert.equal(children[1].readLifecycle().exitObserved, false);
});
