import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import {
  ownedWindowOperationFunctions, ownedWindowOperationScript, ownedWindowOperationTypeDefinition,
  resizeOwnedWindowContent,
} from "./ui-acceptance-window-size.mjs";

const executeFile = promisify(execFile);
const windowsOnly = { skip: process.platform !== "win32", timeout: 40_000 };
const fixtureTypes = String.raw`
public static class OwnedWindowSizeFixture {
  [System.Runtime.InteropServices.DllImport("user32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
  private static extern System.IntPtr CreateWindowEx(uint ex,string cls,string title,uint style,int x,int y,int w,int h,System.IntPtr parent,System.IntPtr menu,System.IntPtr instance,System.IntPtr parameter);
  [System.Runtime.InteropServices.DllImport("user32.dll")] private static extern bool DestroyWindow(System.IntPtr window);
  [System.Runtime.InteropServices.DllImport("user32.dll")] private static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr value);
  [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetThreadDpiAwarenessContext();
  [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool AreDpiAwarenessContextsEqual(System.IntPtr first,System.IntPtr second);
  [System.Runtime.InteropServices.DllImport("user32.dll")] private static extern System.IntPtr GetActiveWindow();
  public static bool Active(System.IntPtr window) { return GetActiveWindow() == window; }
  public static System.IntPtr Create(uint state) {
    System.IntPtr previous = SetThreadDpiAwarenessContext(new System.IntPtr(-4));
    if (previous == System.IntPtr.Zero) throw new System.InvalidOperationException("Fixture DPI context unavailable");
    try {
      // Hidden, non-activating, non-taskbar window with a real resize frame.
      System.IntPtr window = CreateWindowEx(0x08000080,"STATIC","",0x80040000 | state,211,233,400,300,
        System.IntPtr.Zero,System.IntPtr.Zero,System.IntPtr.Zero,System.IntPtr.Zero);
      if (window == System.IntPtr.Zero) throw new System.InvalidOperationException("Fixture HWND unavailable");
      return window;
    } finally {
      if (SetThreadDpiAwarenessContext(previous) == System.IntPtr.Zero)
        throw new System.InvalidOperationException("Fixture DPI restore failed");
    }
  }
  public static void Destroy(System.IntPtr window) {
    if (!DestroyWindow(window)) throw new System.InvalidOperationException("Owned fixture HWND cleanup failed");
  }
}`;

async function powershellJson(body) {
  const executable = join(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows",
    "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -TypeDefinition @'",
    ownedWindowOperationTypeDefinition(), fixtureTypes, "'@",
    ownedWindowOperationFunctions(),
    "Import-Module (Join-Path $PSHOME 'Modules\\CimCmdlets\\CimCmdlets.psd1')",
    body,
  ].join("\n");
  const result = await executeFile(executable, ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true, timeout: 30_000, maxBuffer: 65536,
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PSMODULEPATH")),
      PSModulePath: join(executable, "..", "Modules") },
  });
  assert.equal(result.stderr.trim(), "");
  return JSON.parse(result.stdout.trim());
}

test("native window operations reject invalid identities and size values before any Windows call", () => {
  const valid = { processId: 123, startedAt: "2026-11-24T00:00:00.0000000Z",
    executable: "C:\\fixture\\app.exe", windowId: 456, width: 1040, height: 680 };
  for (const altered of [
    { processId: 0 }, { processId: 1.5 }, { windowId: 0 }, { windowId: Number.MAX_SAFE_INTEGER + 1 },
    { startedAt: "not-a-time" }, { startedAt: "2026-11-24T00:00:00Z'; throw 'injected" },
    { executable: "relative.exe" }, { executable: "C:\\fixture\\..\\other.exe" },
    { executable: "C:\\fixture\\app.exe\n" },
  ]) assert.throws(() => ownedWindowOperationScript({ ...valid, ...altered }, "resize"),
    /Invalid owned native window identity/u);
  for (const value of [0, -1, 1.5, 16385]) {
    assert.throws(() => ownedWindowOperationScript({ ...valid, width: value }, "resize"),
      /Invalid native logical client size/u);
  }
  assert.throws(() => ownedWindowOperationScript(valid, "move"), /Invalid owned native window identity/u);
});

test("Windows owned HWND resize changes only exact client size and rejects changed identities", windowsOnly, async context => {
  const body = String.raw`
function Rejected($operation,[string]$code) {
  try { & $operation | Out-Null; return $false }
  catch {
    $exception=$_.Exception
    while($null -ne $exception.InnerException){$exception=$exception.InnerException}
    return $exception.Message -ceq $code
  }
}
$window=[OwnedWindowSizeFixture]::Create(0)
try {
  $self=Get-CimInstance Win32_Process -Filter ("ProcessId="+$PID) -Property CreationDate,ExecutablePath
  $parent=Get-CimInstance Win32_Process -Filter 'ProcessId=__NODE_PID__' -Property CreationDate,ExecutablePath
  $started=$self.CreationDate.ToUniversalTime().ToString('o')
  $exe=$self.ExecutablePath
  $beforeThread=[OwnedWindowSizeFixture]::GetThreadDpiAwarenessContext()
  $resized=Invoke-OwnedWindowOperation -ExpectedProcessId $PID -ExpectedStartedAt $started -ExpectedExecutable $exe -WindowId $window.ToInt64() -Operation resize -Width 480 -Height 360
  $snapshot=[AcceptanceWindowProbe]::ReadPhysicalBounds($window,[uint32]$PID)
  $rejections=[ordered]@{
    owner=(Rejected { Invoke-OwnedWindowOperation -ExpectedProcessId __NODE_PID__ -ExpectedStartedAt $parent.CreationDate.ToUniversalTime().ToString('o') -ExpectedExecutable $parent.ExecutablePath -WindowId $window.ToInt64() -Operation resize -Width 800 -Height 600 } 'window-owner-changed')
    changedTime=(Rejected { Invoke-OwnedWindowOperation -ExpectedProcessId $PID -ExpectedStartedAt '2000-01-01T00:00:00.0000000Z' -ExpectedExecutable $exe -WindowId $window.ToInt64() -Operation resize -Width 800 -Height 600 } 'process-identity-changed')
    changedExecutable=(Rejected { Invoke-OwnedWindowOperation -ExpectedProcessId $PID -ExpectedStartedAt $started -ExpectedExecutable 'C:\scr-window-fixture-mismatch.exe' -WindowId $window.ToInt64() -Operation resize -Width 800 -Height 600 } 'executable-mismatch')
    missing=(Rejected { Invoke-OwnedWindowOperation -ExpectedProcessId 2147483647 -ExpectedStartedAt $started -ExpectedExecutable $exe -WindowId $window.ToInt64() -Operation resize -Width 800 -Height 600 } 'process-unavailable')
    missingWindow=(Rejected { Invoke-OwnedWindowOperation -ExpectedProcessId $PID -ExpectedStartedAt $started -ExpectedExecutable $exe -WindowId 9007199254740991 -Operation resize -Width 800 -Height 600 } 'window-owner-changed')
    hiddenRestore=(Rejected { Invoke-OwnedWindowOperation -ExpectedProcessId $PID -ExpectedStartedAt $started -ExpectedExecutable $exe -WindowId $window.ToInt64() -Operation restore } 'window-not-visible-minimized')
  }
  $after=[AcceptanceWindowProbe]::ReadPhysicalBounds($window,[uint32]$PID)
  [pscustomobject]@{
    resize=$resized;rejections=$rejections
    unchangedAfterRejections=($snapshot.Bounds.Equals($after.Bounds) -and $snapshot.ClientBounds.Equals($after.ClientBounds))
    threadRestored=[OwnedWindowSizeFixture]::AreDpiAwarenessContextsEqual($beforeThread,[OwnedWindowSizeFixture]::GetThreadDpiAwarenessContext())
    hidden=(-not [AcceptanceWindowProbe]::IsWindowVisible($window))
    activated=[OwnedWindowSizeFixture]::Active($window)
  } | ConvertTo-Json -Depth 8 -Compress
} finally {[OwnedWindowSizeFixture]::Destroy($window)}
`;
  const result = await powershellJson(body.replaceAll("__NODE_PID__", String(process.pid)));
  assert.equal(result.resize.ok, true);
  assert.equal(result.resize.operation, "resize");
  assert.equal(result.resize.setupOnly, true);
  assert.equal(result.resize.activationRequested, false);
  const before = result.resize.before, after = result.resize.after;
  assert.equal(after.clientUnit, "win32-physical-client-pixels-per-monitor-v2");
  assert.equal(after.physicalClientBounds.width, Math.round(480 * after.dpi / 96));
  assert.equal(after.physicalClientBounds.height, Math.round(360 * after.dpi / 96));
  assert.equal(after.physicalBounds.x, before.physicalBounds.x);
  assert.equal(after.physicalBounds.y, before.physicalBounds.y);
  assert.equal(before.visible, false);
  assert.equal(after.visible, false);
  assert.ok(before.physicalBounds.width > before.physicalClientBounds.width, "Fixture must exercise real non-client frame offsets.");
  assert.deepEqual(result.rejections, { owner: true, changedTime: true, changedExecutable: true, missing: true, missingWindow: true, hiddenRestore: true });
  assert.equal(result.unchangedAfterRejections, true);
  assert.equal(result.threadRestored, true);
  assert.equal(result.hidden, true);
  assert.equal(result.activated, false);
  context.diagnostic("Resized the hidden owned client to " + after.physicalClientBounds.width + "x" +
    after.physicalClientBounds.height + " physical pixels at DPI " + after.dpi + "; origin and visibility unchanged.");
});

test("Windows resize refuses minimized and maximized hidden HWNDs without showing them", windowsOnly, async () => {
  const result = await powershellJson(String.raw`
$self=Get-CimInstance Win32_Process -Filter ("ProcessId="+$PID) -Property CreationDate,ExecutablePath
$started=$self.CreationDate.ToUniversalTime().ToString('o')
$records=@()
foreach($state in @(0x20000000,0x01000000)) {
  $window=[OwnedWindowSizeFixture]::Create([uint32]$state)
  try {
    $before=[AcceptanceWindowProbe]::ReadPhysicalBounds($window,[uint32]$PID)
    $flag=if($state -eq 0x20000000){[AcceptanceWindowProbe]::IsIconic($window)}else{[AcceptanceWindowProbe]::IsZoomed($window)}
    $resizeRejected=$false
    try {Invoke-OwnedWindowOperation -ExpectedProcessId $PID -ExpectedStartedAt $started -ExpectedExecutable $self.ExecutablePath -WindowId $window.ToInt64() -Operation resize -Width 480 -Height 360 | Out-Null}
    catch {$errorValue=$_.Exception;while($null -ne $errorValue.InnerException){$errorValue=$errorValue.InnerException};$resizeRejected=$errorValue.Message -ceq 'window-not-normal'}
    $restoreRejected=$false
    try {Invoke-OwnedWindowOperation -ExpectedProcessId $PID -ExpectedStartedAt $started -ExpectedExecutable $self.ExecutablePath -WindowId $window.ToInt64() -Operation restore | Out-Null}
    catch {$errorValue=$_.Exception;while($null -ne $errorValue.InnerException){$errorValue=$errorValue.InnerException};$restoreRejected=$errorValue.Message -ceq 'window-not-visible-minimized'}
    $after=[AcceptanceWindowProbe]::ReadPhysicalBounds($window,[uint32]$PID)
    $records += [pscustomobject]@{
      flagPresent=$flag;resizeRejected=$resizeRejected;restoreRejected=$restoreRejected
      unchanged=($before.Bounds.Equals($after.Bounds) -and $before.ClientBounds.Equals($after.ClientBounds))
      hidden=(-not [AcceptanceWindowProbe]::IsWindowVisible($window));activated=[OwnedWindowSizeFixture]::Active($window)
    }
  } finally {[OwnedWindowSizeFixture]::Destroy($window)}
}
ConvertTo-Json -InputObject $records -Depth 4 -Compress
`);
  assert.equal(result.length, 2);
  for (const entry of result) {
    assert.equal(entry.flagPresent, true);
    assert.equal(entry.resizeRejected, true);
    assert.equal(entry.restoreRejected, true);
    assert.equal(entry.unchanged, true);
    assert.equal(entry.hidden, true);
    assert.equal(entry.activated, false);
  }
});

test("Windows exported resize API rejects an HWND not owned by its exact process", windowsOnly, async () => {
  const result = await powershellJson(
    "$identity=Get-CimInstance Win32_Process -Filter 'ProcessId=" + process.pid + "' -Property CreationDate,ExecutablePath\n" +
    "[pscustomobject]@{startedAt=$identity.CreationDate.ToUniversalTime().ToString('o');executable=$identity.ExecutablePath}|ConvertTo-Json -Compress");
  await assert.rejects(() => resizeOwnedWindowContent({
    processId: process.pid, startedAt: result.startedAt, executable: result.executable,
    windowId: Number.MAX_SAFE_INTEGER, width: 1040, height: 680, environment: process.env,
  }), error => error.code === "window-owner-changed");
});
