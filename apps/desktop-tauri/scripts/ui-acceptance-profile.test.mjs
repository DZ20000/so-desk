import "./ui-acceptance-driver-transport.test.mjs";
import "./ui-acceptance-browser.test.mjs";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { nativeWindowProbeFailure, nativeWindowProbeScript, nativeWindowProbeTypeDefinition, ownedProcessInventoryProbeScript, ownershipProbeFailure, readNativeWindow, readWebViewDriverVersion, waitForOwnedProcessesExit, webViewDriverCompatibility, webViewProfileProbeScript } from "./ui-acceptance-webdriver.mjs";

const executeFile = promisify(execFile);
const windowsOnly = { skip: process.platform !== "win32", timeout: 30_000 };

async function fixture(context) {
  const parent = await mkdtemp(join(tmpdir(), "tauri-profile-boundary-"));
  context.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, "owned's run", "webview");
  await mkdir(root, { recursive: true });
  return { parent, root, profile: join(root, "EBWebView") };
}

async function powershellJson(script) {
  const executable = join(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows",
    "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const result = await executeFile(executable, ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true, timeout: 20_000, maxBuffer: 65536,
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PSMODULEPATH")),
      PSModulePath: join(executable, "..", "Modules") },
  });
  assert.equal(result.stderr.trim(), "");
  return JSON.parse(result.stdout.trim());
}

async function acceptedProfiles(root, candidates) {
  const quote = value => "'" + value.replaceAll("'", "''") + "'";
  const script = [
    "$ErrorActionPreference = 'Stop'",
    webViewProfileProbeScript(root),
    "$candidates = @(" + candidates.map(quote).join(",") + ")",
    "[pscustomobject]@{ accepted = @($candidates | ForEach-Object { Test-OwnedAcceptanceWebViewProfile $_ }) } | ConvertTo-Json -Compress",
  ].join("\n");
  return (await powershellJson(script)).accepted;
}

test("profile root refuses relative, traversing and control-character paths", () => {
  for (const root of ["relative", "C:\\owned\\..\\foreign", "C:\\owned\nforeign"]) {
    assert.throws(() => webViewProfileProbeScript(root), /Invalid owned WebView2 profile root/u);
  }
});

test("Windows profile ownership accepts only the exact ordinary EBWebView directory", windowsOnly, async context => {
  const { parent, root, profile } = await fixture(context);
  const nested = join(profile, "nested");
  const other = join(root, "other");
  const neighbor = join(parent, "neighbor", "webview", "EBWebView");
  await Promise.all([mkdir(nested, { recursive: true }), mkdir(other), mkdir(neighbor, { recursive: true })]);
  assert.deepEqual(await acceptedProfiles(root, [
    profile, profile.toLowerCase(), root, other, nested, neighbor, "EBWebView",
    root + "\\other\\..\\EBWebView",
  ]), [true, true, false, false, false, false, false, false]);
});

test("Windows profile ownership rejects missing paths and files at the expected name", windowsOnly, async context => {
  const { root, profile } = await fixture(context);
  assert.deepEqual(await acceptedProfiles(root, [profile]), [false]);
  await writeFile(profile, "not-a-directory");
  assert.deepEqual(await acceptedProfiles(root, [profile]), [false]);
});

test("Windows profile ownership rejects a junction at EBWebView or an ancestor and preserves its target", windowsOnly, async context => {
  const { parent, root, profile } = await fixture(context);
  const external = join(parent, "external");
  await mkdir(external);
  await writeFile(join(external, "keep"), "untouched");
  await symlink(external, profile, "junction");
  assert.deepEqual(await acceptedProfiles(root, [profile]), [false]);
  assert.equal(await readFile(join(external, "keep"), "utf8"), "untouched");

  const realRoot = join(parent, "ordinary-root");
  const linkedRoot = join(parent, "linked-root");
  await mkdir(join(realRoot, "EBWebView"), { recursive: true });
  await writeFile(join(realRoot, "EBWebView", "keep"), "ancestor-target");
  await symlink(realRoot, linkedRoot, "junction");
  assert.deepEqual(await acceptedProfiles(linkedRoot, [join(linkedRoot, "EBWebView")]), [false]);
  assert.equal(await readFile(join(realRoot, "EBWebView", "keep"), "utf8"), "ancestor-target");
});

test("WebDriver version compatibility allows revision differences but rejects each mismatched required part", () => {
  assert.deepEqual(webViewDriverCompatibility("158.0.4370.30", "158.0.4370.33"), {
    driverVersion: "158.0.4370.30", runtimeVersion: "158.0.4370.33",
    compatible: true, requiredMatch: "major-minor-build",
  });
  assert.equal(webViewDriverCompatibility("158.0.4370.33", "158.0.4370.33").compatible, true);
  for (const driver of ["157.0.4370.33", "158.1.4370.33", "158.0.4369.33"]) {
    assert.equal(webViewDriverCompatibility(driver, "158.0.4370.33").compatible, false, driver);
  }
});

test("WebDriver version compatibility rejects malformed versions without retaining supplied text", () => {
  for (const invalid of [undefined, null, 158, "", "158.0.4370", "158.0.4370.33.1",
    " 158.0.4370.33", "158.0.4370.33\n", "0158.0.4370.33", "-1.0.4370.33",
    "158.0.65536.33", "158.0.4370.33-private", "synthetic-private-version"]) {
    for (const kind of ["driver", "runtime"]) {
      assert.throws(() => kind === "driver"
        ? webViewDriverCompatibility(invalid, "158.0.4370.33")
        : webViewDriverCompatibility("158.0.4370.33", invalid), error => {
        assert.equal(error.code, "WEBVIEW2_" + kind.toUpperCase() + "_VERSION_INVALID");
        assert.equal(JSON.stringify({ message: error.message, ...error }).includes("synthetic-private"), false);
        return true;
      });
    }
  }
});

test("WebDriver PE version probe rejects noncanonical paths before launching a probe", async () => {
  for (const path of ["msedgedriver.exe", "C:\\fixture\\..\\msedgedriver.exe", "C:\\fixture\\bad\n.exe"]) {
    await assert.rejects(readWebViewDriverVersion(path, {}), /^Error: Invalid Edge WebDriver executable path\.$/u);
  }
});

test("Windows WebDriver PE version probe reads an actual PE through a quoted literal path", windowsOnly, async context => {
  const { root } = await fixture(context);
  const executable = join(root, "driver'$(Write-Output injected);.exe");
  const script = [
    "$ErrorActionPreference='Stop'",
    "$source='using System.Reflection; [assembly: AssemblyFileVersion(\"158.0.4370.33\")] " +
      "public class DriverVersionFixture { public static int Main() { return 91; } }'",
    "Add-Type -TypeDefinition $source -OutputAssembly '" + executable.replaceAll("'", "''") + "' -OutputType ConsoleApplication",
    "[pscustomobject]@{ created=$true } | ConvertTo-Json -Compress",
  ].join("\n");
  assert.equal((await powershellJson(script)).created, true);
  const version = await readWebViewDriverVersion(executable, process.env);
  assert.equal(version, "158.0.4370.33");
  assert.equal(webViewDriverCompatibility(version, "158.0.4370.30").compatible, true);
  assert.equal(webViewDriverCompatibility(version, "157.0.4341.60").compatible, false);
});

test("Windows WebDriver PE version probe rejects missing metadata and redacts missing-file diagnostics", windowsOnly, async context => {
  const { root } = await fixture(context);
  const noMetadata = join(root, "not-a-pe.exe");
  await writeFile(noMetadata, "ordinary text without PE version metadata");
  await assert.rejects(readWebViewDriverVersion(noMetadata, process.env),
    error => error.code === "WEBVIEW2_DRIVER_VERSION_INVALID");
  const privatePath = join(root, "synthetic-private-driver.exe");
  await assert.rejects(readWebViewDriverVersion(privatePath, process.env), error => {
    assert.equal(error.code, "WEBVIEW2_DRIVER_VERSION_UNAVAILABLE");
    assert.equal(error.reason, "nonzero-exit");
    for (const property of ["cause", "stdout", "stderr", "cmd"]) assert.equal(Object.hasOwn(error, property), false);
    assert.equal(JSON.stringify({ message: error.message, ...error }).includes("synthetic-private"), false);
    assert.ok(error.probeDurationMs >= 0);
    return true;
  });
});

test("ownership probe diagnostics classify failures without retaining process output or secrets", () => {
  const privateDetail = "synthetic-private-command-and-output";
  const cases = [
    [Object.assign(new Error(privateDetail), { killed: true, signal: "SIGTERM" }), "timed-out"],
    [new SyntaxError(privateDetail), "invalid-json"],
    [Object.assign(new Error(privateDetail), { code: 1 }), "nonzero-exit"],
    [Object.assign(new Error(privateDetail), { code: "ENOENT" }), "launch-failed"],
    [Object.assign(new Error(privateDetail), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", killed: true }), "output-limit"],
    [new Error(privateDetail), "unavailable"],
  ];
  for (const [original, reason] of cases) {
    original.stdout = privateDetail;
    original.stderr = privateDetail;
    original.cmd = privateDetail;
    const failure = ownershipProbeFailure(original, 20123.4);
    assert.equal(failure.reason, reason);
    assert.equal(failure.probeDurationMs, 20123);
    assert.match(failure.code, /^WEBVIEW2_PROBE_[A-Z_]+$/u);
    assert.equal(Object.hasOwn(failure, "cause"), false);
    assert.equal(JSON.stringify({ message: failure.message, ...failure }).includes(privateDetail), false);
  }
});

test("native window probe diagnostics classify failures without retaining process output or secrets", () => {
  const privateDetail = "synthetic-private-native-command-and-output";
  const cases = [
    [Object.assign(new Error(privateDetail), { code: "ETIMEDOUT" }), "timed-out"],
    [Object.assign(new Error(privateDetail), { killed: true }), "timed-out"],
    [Object.assign(new Error(privateDetail), { code: "ENOENT" }), "launch-failed"],
    [Object.assign(new Error(privateDetail), { code: "EACCES" }), "launch-failed"],
    [Object.assign(new Error(privateDetail), { code: "EPERM" }), "launch-failed"],
    [Object.assign(new Error(privateDetail), { code: 7 }), "nonzero-exit"],
    [Object.assign(new Error(privateDetail), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", killed: true }), "output-limit"],
    [new SyntaxError(privateDetail), "invalid-json"],
    [new Error(privateDetail), "unavailable"],
    [new Error(privateDetail), "invalid-shape", "invalid-shape"],
    [new Error(privateDetail), "identity-mismatch", "identity-mismatch"],
    [new Error(privateDetail), "unavailable", privateDetail],
  ];
  for (const [original, reason, validationReason] of cases) {
    Object.assign(original, { stdout: privateDetail, stderr: privateDetail, cmd: privateDetail, cause: new Error(privateDetail) });
    const failure = nativeWindowProbeFailure(original, 8123.6, validationReason);
    assert.equal(failure.reason, reason);
    assert.equal(failure.probeDurationMs, 8124);
    assert.match(failure.message, /^The owned native window state could not be verified\. \(/u);
    assert.match(failure.code, /^NATIVE_WINDOW_PROBE_[A-Z_]+$/u);
    assert.equal(failure.probeExitCode, reason === "nonzero-exit" ? 7 : undefined);
    for (const property of ["cause", "stdout", "stderr", "cmd"]) assert.equal(Object.hasOwn(failure, property), false);
    assert.equal(JSON.stringify({ message: failure.message, ...failure }).includes(privateDetail), false);
  }
  assert.equal(nativeWindowProbeFailure(undefined, -5).probeDurationMs, 0);
  assert.equal(nativeWindowProbeFailure(undefined, NaN).probeDurationMs, 0);
});

test("Windows identity snapshot retains the actual owned subtree and exact creation times", windowsOnly, async context => {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "Import-Module (Join-Path $PSHOME 'Modules\\CimCmdlets\\CimCmdlets.psd1')",
    "$clock = [Diagnostics.Stopwatch]::StartNew()",
    ownedProcessInventoryProbeScript(process.pid),
    "$snapshotMs = $clock.Elapsed.TotalMilliseconds",
    "$ownedRoot = $processById[" + process.pid + "]",
    "$rootRecord = @($identities | Where-Object { $_.processId -eq " + process.pid + " })",
    "$childRecord = @($identities | Where-Object { $_.processId -eq $PID })",
    "[pscustomobject]@{ rootPresent = $rootRecord.Count -eq 1; childPresent = $childRecord.Count -eq 1; " +
      "childParentMatches = $childRecord[0].parentProcessId -eq " + process.pid + "; " +
      "parentExcluded = " + process.ppid + " -notin $identities.processId; " +
      "rootCreationMatches = $rootRecord[0].startedAt -eq $ownedRoot.CreationDate.ToUniversalTime().ToString('o'); " +
      "childCreationMatches = $childRecord[0].startedAt -eq $processById[[int]$PID].CreationDate.ToUniversalTime().ToString('o'); " +
      "bounded = -not $processBoundExceeded; ownedCount = $identities.Count; snapshotMs = [math]::Round($snapshotMs, 1) } | ConvertTo-Json -Compress",
  ].join("\n");
  const result = await powershellJson(script);
  for (const key of ["rootPresent", "childPresent", "childParentMatches", "parentExcluded",
    "rootCreationMatches", "childCreationMatches", "bounded"]) assert.equal(result[key], true, key);
  assert.ok(result.ownedCount >= 2 && result.ownedCount <= 128);
  context.diagnostic("One CIM snapshot built " + result.ownedCount + " actual owned identities in " + result.snapshotMs + " ms.");
});

async function closeOwnedChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, "close");
  child.stdin.end("exit\n");
  const deadline = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }, 5_000);
  deadline.unref();
  try { await closed; } finally { clearTimeout(deadline); }
}

async function ownedChildren(context, count) {
  const children = [];
  context.after(() => Promise.all(children.map(closeOwnedChild)));
  for (let index = 0; index < count; index += 1) {
    const child = spawn(process.execPath, ["-e",
      "process.stdin.once('data', () => process.exit(0)); process.stdin.resume();"], {
      windowsHide: true, stdio: ["pipe", "ignore", "ignore"],
    });
    children.push(child);
    child.stdin.on("error", () => {});
    await once(child, "spawn");
  }
  return children;
}

async function childIdentities(children) {
  const filter = children.map(child => "ProcessId=" + child.pid).join(" OR ");
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "Import-Module (Join-Path $PSHOME 'Modules\\CimCmdlets\\CimCmdlets.psd1')",
    "$identities = @(Get-CimInstance Win32_Process -Filter '" + filter + "' -Property ProcessId,CreationDate | ForEach-Object {",
    "  [pscustomobject]@{ processId = [int]$_.ProcessId; startedAt = $_.CreationDate.ToUniversalTime().ToString('o') }",
    "})",
    "[pscustomobject]@{ identities = $identities } | ConvertTo-Json -Depth 3 -Compress",
  ].join("\n");
  const result = await powershellJson(script);
  assert.equal(result.identities.length, children.length);
  assert.deepEqual(result.identities.map(entry => entry.processId).sort(), children.map(child => child.pid).sort());
  return result.identities;
}

test("Windows exit verification observes all captured owned children after their actual exit", windowsOnly, async context => {
  const children = await ownedChildren(context, 3);
  const identities = await childIdentities(children);
  await Promise.all(children.map(closeOwnedChild));
  const started = performance.now();
  assert.deepEqual(await waitForOwnedProcessesExit(identities, process.env), { exited: true, reason: "exited" });
  context.diagnostic("Verified three actual child exits in " + Math.round(performance.now() - started) + " ms.");
});

test("Windows exit verification retains live children and rejects a mismatched creation time", windowsOnly, async context => {
  const children = await ownedChildren(context, 3);
  const identities = await childIdentities(children);
  const changed = identities.map((entry, index) => index === 0
    ? { ...entry, startedAt: "2000-01-01T00:00:00.0000000Z" } : entry);
  assert.deepEqual(await waitForOwnedProcessesExit(changed, process.env), { exited: false, reason: "identity-changed" });
  const started = performance.now();
  assert.deepEqual(await waitForOwnedProcessesExit(identities, process.env), { exited: false, reason: "still-running" });
  assert.ok(children.every(child => child.exitCode === null && child.signalCode === null));
  context.diagnostic("Retained three live exact identities after " + Math.round(performance.now() - started) + " ms.");
});


test("native window probe refuses invalid process and window identities", () => {
  for (const processId of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => nativeWindowProbeScript(processId), /Invalid native window probe identity/u);
  }
  for (const windowId of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => nativeWindowProbeScript(process.pid, windowId), /Invalid native window probe identity/u);
  }
});

test("Windows physical window probe restores its own thread DPI context after an invalid HWND", windowsOnly, async () => {
  // Compile the production reader and test wrapper in one assembly. The wrapper
  // uses a real Windows thread context; it creates no window and sends no input.
  const wrapper = `
public static class AcceptanceDpiRestorationTest {
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  private static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr value);
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  private static extern System.IntPtr GetThreadDpiAwarenessContext();
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  private static extern bool AreDpiAwarenessContextsEqual(System.IntPtr first,System.IntPtr second);
  public static bool[] Check(uint expectedOwner) {
    System.IntPtr previous = SetThreadDpiAwarenessContext(new System.IntPtr(-1));
    if (previous == System.IntPtr.Zero) throw new System.InvalidOperationException("Test DPI context unavailable");
    try {
      System.IntPtr before = GetThreadDpiAwarenessContext();
      bool rejected = false;
      try {
        AcceptanceWindowProbe.ReadPhysicalBounds(System.IntPtr.Zero,expectedOwner);
      } catch (System.InvalidOperationException error) {
        rejected = error.Message == "Window ownership changed";
      }
      System.IntPtr after = GetThreadDpiAwarenessContext();
      return new bool[] {
        AreDpiAwarenessContextsEqual(before,new System.IntPtr(-1)),
        rejected,
        AreDpiAwarenessContextsEqual(before,after)
      };
    } finally {
      if (SetThreadDpiAwarenessContext(previous) == System.IntPtr.Zero)
        throw new System.InvalidOperationException("Test DPI context restoration failed");
    }
  }
}`;
  const result = await powershellJson([
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -TypeDefinition @'",
    nativeWindowProbeTypeDefinition(),
    wrapper,
    "'@",
    "[pscustomobject]@{ checks = [AcceptanceDpiRestorationTest]::Check([uint32]$PID) } | ConvertTo-Json -Compress",
  ].join("\n"));
  assert.deepEqual(result.checks, [true, true, true]);
});

test("Windows native window readback rejects an HWND without this test process ownership", windowsOnly, async () => {
  await assert.rejects(() => readNativeWindow(process.pid, process.env, Number.MAX_SAFE_INTEGER), error => {
    assert.match(error.message, /^The owned native window state could not be verified\. \(nonzero-exit,/u);
    assert.equal(error.reason, "nonzero-exit");
    assert.equal(error.code, "NATIVE_WINDOW_PROBE_NONZERO_EXIT");
    assert.equal(error.probeExitCode, 1);
    assert.ok(Number.isSafeInteger(error.probeDurationMs) && error.probeDurationMs >= 0);
    for (const property of ["cause", "stdout", "stderr", "cmd"]) assert.equal(Object.hasOwn(error, property), false);
    return true;
  });
});


test("Windows native client probe measures an owned hidden window without activating it", windowsOnly, async context => {
  const wrapper = `
public static class AcceptanceHiddenClientTest {
  public struct Evidence {
    public bool Hidden,OwnerRejected,ThreadRestored;
    public int ClientX,ClientY,ClientWidth,ClientHeight;
    public int WindowWidth,WindowHeight,FrameWidth,FrameHeight,FrameHresult;
    public bool FrameAvailable;
    public uint Dpi;
  }
  [System.Runtime.InteropServices.DllImport("user32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
  private static extern System.IntPtr CreateWindowEx(uint extendedStyle,string className,string title,uint style,
    int x,int y,int width,int height,System.IntPtr parent,System.IntPtr menu,System.IntPtr instance,System.IntPtr parameter);
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  private static extern bool DestroyWindow(System.IntPtr window);
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  private static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr value);
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  private static extern System.IntPtr GetThreadDpiAwarenessContext();
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  private static extern bool AreDpiAwarenessContextsEqual(System.IntPtr first,System.IntPtr second);
  public static Evidence Check(uint expectedOwner) {
    System.IntPtr previous = SetThreadDpiAwarenessContext(new System.IntPtr(-4));
    if (previous == System.IntPtr.Zero) throw new System.InvalidOperationException("Test DPI context unavailable");
    System.IntPtr window = System.IntPtr.Zero;
    try {
      // WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW and WS_POPUP without WS_VISIBLE.
      window = CreateWindowEx(0x08000080,"STATIC","",0x80000000,0,0,320,240,
        System.IntPtr.Zero,System.IntPtr.Zero,System.IntPtr.Zero,System.IntPtr.Zero);
      if (window == System.IntPtr.Zero) throw new System.InvalidOperationException("Hidden test window unavailable");
      if (SetThreadDpiAwarenessContext(new System.IntPtr(-1)) == System.IntPtr.Zero)
        throw new System.InvalidOperationException("Test unaware context unavailable");
      System.IntPtr before = GetThreadDpiAwarenessContext();
      AcceptanceWindowProbe.PhysicalState actual = AcceptanceWindowProbe.ReadPhysicalBounds(window,expectedOwner);
      bool ownerRejected = false;
      try {
        AcceptanceWindowProbe.ReadPhysicalBounds(window,expectedOwner + 1);
      } catch (System.InvalidOperationException error) {
        ownerRejected = error.Message == "Window ownership changed";
      }
      return new Evidence {
        Hidden = !AcceptanceWindowProbe.IsWindowVisible(window),
        OwnerRejected = ownerRejected,
        ThreadRestored = AreDpiAwarenessContextsEqual(before,GetThreadDpiAwarenessContext()),
        ClientX = actual.ClientBounds.Left, ClientY = actual.ClientBounds.Top,
        ClientWidth = actual.ClientBounds.Right - actual.ClientBounds.Left,
        ClientHeight = actual.ClientBounds.Bottom - actual.ClientBounds.Top,
        WindowWidth = actual.Bounds.Right - actual.Bounds.Left,
        WindowHeight = actual.Bounds.Bottom - actual.Bounds.Top,
        Dpi = actual.Dpi,
        FrameAvailable = actual.ExtendedFrameAvailable, FrameHresult = actual.ExtendedFrameHresult,
        FrameWidth = actual.ExtendedFrameBounds.Right - actual.ExtendedFrameBounds.Left,
        FrameHeight = actual.ExtendedFrameBounds.Bottom - actual.ExtendedFrameBounds.Top
      };
    } finally {
      try {
        if (window != System.IntPtr.Zero && !DestroyWindow(window))
          throw new System.InvalidOperationException("Owned hidden window cleanup failed");
      } finally {
        if (SetThreadDpiAwarenessContext(previous) == System.IntPtr.Zero)
          throw new System.InvalidOperationException("Test DPI context restoration failed");
      }
    }
  }
}`;
  const result = await powershellJson([
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -TypeDefinition @'",
    nativeWindowProbeTypeDefinition(),
    wrapper,
    "'@",
    "[AcceptanceHiddenClientTest]::Check([uint32]$PID) | ConvertTo-Json -Compress",
  ].join("\n"));
  assert.deepEqual([result.ClientX, result.ClientY, result.ClientWidth, result.ClientHeight], [0, 0, 320, 240]);
  assert.deepEqual([result.WindowWidth, result.WindowHeight], [320, 240]);
  assert.equal(result.Hidden, true);
  assert.equal(result.OwnerRejected, true);
  assert.equal(result.ThreadRestored, true);
  assert.ok(Number.isInteger(result.Dpi) && result.Dpi >= 96);
  assert.ok(Number.isInteger(result.FrameHresult));
  assert.equal(result.FrameAvailable,
    result.FrameHresult === 0 && result.FrameWidth > 0 && result.FrameHeight > 0);
  context.diagnostic("Owned hidden client measured 320x240 physical pixels at DPI " + result.Dpi +
    "; DWM status " + (result.FrameAvailable ? "available" : "unavailable") + ".");
});
