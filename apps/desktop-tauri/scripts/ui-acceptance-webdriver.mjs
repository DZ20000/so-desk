import { execFile, spawn } from "node:child_process";
import { createServer } from "node:net";
import { join, win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createWebDriverTransport, observeDriverProcess } from "./ui-acceptance-driver-transport.mjs";
import { stopOwnedAcceptanceChild } from "./ui-acceptance-child-lifecycle.mjs";

const executeFile = promisify(execFile);

export function webViewProfileProbeScript(root) {
  if (typeof root !== "string" || !win32.isAbsolute(root)
    || win32.normalize(root) !== root || /[\0\r\n]/u.test(root)) {
    throw new Error("Invalid owned WebView2 profile root.");
  }
  const expected = win32.join(root, "EBWebView");
  return String.raw`
function Test-OwnedAcceptanceWebViewProfile([string]$candidate) {
  try {
    if ([string]::IsNullOrWhiteSpace($candidate) -or -not [IO.Path]::IsPathRooted($candidate)) { return $false }
    $actual = [IO.Path]::GetFullPath($candidate).TrimEnd('\')
    $expected = '${expected.replaceAll("'", "''")}'
    if (-not [string]::Equals($candidate.TrimEnd('\'), $actual, [StringComparison]::OrdinalIgnoreCase) -or
      -not [string]::Equals($actual, $expected, [StringComparison]::OrdinalIgnoreCase)) { return $false }
    $current = $actual
    while (-not [string]::IsNullOrEmpty($current)) {
      $directory = Get-Item -LiteralPath $current -Force -ErrorAction Stop
      if (-not $directory.PSIsContainer -or
        ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }
      $current = [IO.Path]::GetDirectoryName($current)
    }
    return $true
  } catch { return $false }
}
`;
}

// One identity snapshot avoids two CIM round trips per descendant. Command lines
// are excluded; the caller reads only its verified debugger owner's command line.
export function ownedProcessInventoryProbeScript(processId) {
  if (!Number.isInteger(processId) || processId < 1) throw new Error("Invalid owned process root.");
  return String.raw`
$processSnapshot = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name,ExecutablePath)
$processById = @{}
$childrenByParent = @{}
foreach ($entry in $processSnapshot) {
  $identityId = [int]$entry.ProcessId
  $parentId = [int]$entry.ParentProcessId
  $processById[$identityId] = $entry
  if (-not $childrenByParent.ContainsKey($parentId)) { $childrenByParent[$parentId] = [Collections.Generic.List[int]]::new() }
  $childrenByParent[$parentId].Add($identityId)
}
$pending = [Collections.Generic.Queue[int]]::new()
$pending.Enqueue(${processId})
$seen = [Collections.Generic.HashSet[int]]::new()
$identities = @()
$processBoundExceeded = $false
while ($pending.Count -gt 0) {
  $identityProcessId = $pending.Dequeue()
  if (-not $seen.Add($identityProcessId)) { continue }
  if ($seen.Count -gt 128) { $processBoundExceeded = $true; break }
  $identity = $processById[$identityProcessId]
  if ($null -eq $identity) { continue }
  $identities += [pscustomobject]@{ processId = [int]$identity.ProcessId; parentProcessId = [int]$identity.ParentProcessId; startedAt = $identity.CreationDate.ToUniversalTime().ToString('o') }
  foreach ($childId in $childrenByParent[$identityProcessId]) {
    if ($processById[$childId].CreationDate -ge $identity.CreationDate) { $pending.Enqueue($childId) }
  }
}
`;
}

export function ownershipProbeFailure(error, elapsedMs) {
  const reason = error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "output-limit"
    : error?.code === "ETIMEDOUT" || error?.killed === true ? "timed-out"
    : error instanceof SyntaxError ? "invalid-json"
    : Number.isInteger(error?.code) ? "nonzero-exit"
    : ["ENOENT", "EACCES", "EPERM"].includes(error?.code) ? "launch-failed" : "unavailable";
  const probeDurationMs = Number.isFinite(elapsedMs) ? Math.max(0, Math.round(elapsedMs)) : 0;
  return Object.assign(new Error(`WebView2 ownership verification was unavailable (${reason}, ${probeDurationMs} ms); no driver was attached.`), {
    code: `WEBVIEW2_PROBE_${reason.replaceAll("-", "_").toUpperCase()}`, reason, probeDurationMs,
  });
}
export function ownershipProbeScript(processId, debugPort, profile, expected) {
  if (!Number.isInteger(processId) || processId < 1 || !Number.isInteger(debugPort)
    || debugPort < 1024 || debugPort > 65535 || typeof profile !== "string"
    || !win32.isAbsolute(profile) || /[\0\r\n]/u.test(profile)
    || !Number.isInteger(expected?.parentProcessId) || expected.parentProcessId < 1
    || typeof expected.executable !== "string" || !win32.isAbsolute(expected.executable)
    || /[\0\r\n]/u.test(expected.executable)
    || !Number.isFinite(Date.parse(expected.startedAfter))) {
    throw new Error("Invalid owned WebView2 probe input.");
  }
  return String.raw`
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1')
Import-Module (Join-Path $PSHOME 'Modules\CimCmdlets\CimCmdlets.psd1')
Import-Module (Join-Path $PSHOME 'Modules\NetTCPIP\NetTCPIP.psd1')
${webViewProfileProbeScript(profile)}
function Reject-Ownership([string]$reason) {
  [pscustomobject]@{ owned = $false; failure = $reason } | ConvertTo-Json -Compress
  exit 0
}
$listeners = @(Get-NetTCPConnection -State Listen -LocalPort ${debugPort} -ErrorAction Stop)
if ($listeners.Count -eq 0 -or @($listeners | Where-Object { $_.LocalAddress -notin @('127.0.0.1', '::1') }).Count -gt 0) { Reject-Ownership 'not-loopback' }
$owners = @($listeners.OwningProcess | Select-Object -Unique)
if ($owners.Count -ne 1) { Reject-Ownership 'ambiguous-owner' }
$browserProcessId = [int]$owners[0]
${ownedProcessInventoryProbeScript(processId)}
if ($processBoundExceeded) { Reject-Ownership 'process-bound' }
$currentProcessId = $browserProcessId
$owned = $false
for ($depth = 0; $depth -lt 32 -and $currentProcessId -gt 0; $depth++) {
  if ($currentProcessId -eq ${processId}) { $owned = $true; break }
  $entry = $processById[$currentProcessId]
  if ($null -eq $entry) { break }
  $parentEntry = $processById[[int]$entry.ParentProcessId]
  if ($null -eq $parentEntry -or $parentEntry.CreationDate -gt $entry.CreationDate) { break }
  $currentProcessId = [int]$entry.ParentProcessId
}
if (-not $owned -or $browserProcessId -eq ${processId}) { Reject-Ownership 'foreign-debugger' }
$app = $processById[${processId}]
if ($null -eq $app -or $app.ParentProcessId -ne ${expected.parentProcessId} -or
    -not [string]::Equals($app.ExecutablePath, '${expected.executable.replaceAll("'", "''")}', [StringComparison]::OrdinalIgnoreCase) -or
    $app.CreationDate.ToUniversalTime() -lt [DateTime]::Parse('${new Date(expected.startedAfter).toISOString()}').ToUniversalTime()) { Reject-Ownership 'app-identity' }
$browser = Get-CimInstance Win32_Process -Filter "ProcessId=$browserProcessId" -Property Name,CommandLine,ExecutablePath,CreationDate
$browserIdentity = $processById[$browserProcessId]
if ($null -eq $browser -or $null -eq $browserIdentity -or
    $browser.CreationDate -ne $browserIdentity.CreationDate -or
    -not [string]::Equals($browser.ExecutablePath, $browserIdentity.ExecutablePath, [StringComparison]::OrdinalIgnoreCase)) { Reject-Ownership 'foreign-debugger' }
if ($browser.Name -ne 'msedgewebview2.exe' -or $browserIdentity.Name -ne 'msedgewebview2.exe') { Reject-Ownership 'not-webview2' }
$match = [regex]::Match($browser.CommandLine, '(?:^|\s)(?:"--user-data-dir=([^"]+)"|--user-data-dir="([^"]+)"|--user-data-dir=([^\s"]+))(?=\s|$)')
if (-not $match.Success) { Reject-Ownership 'profile-unavailable' }
$profile = @($match.Groups | Select-Object -Skip 1 | Where-Object Success | Select-Object -ExpandProperty Value)[0]
if (-not (Test-OwnedAcceptanceWebViewProfile $profile)) { Reject-Ownership 'foreign-profile' }
$version = (Get-Item -LiteralPath $browser.ExecutablePath).VersionInfo.FileVersion
[pscustomobject]@{ owned = $true; browserProcessId = $browserProcessId; profileMatches = $true; profileLayout = 'webview2-ebwebview'; runtimeVersion = $version; processes = @($identities) } | ConvertTo-Json -Depth 4 -Compress
`;
}

async function powershellJson(script, environment, timeout = 20_000) {
  const powershell = join(environment.SystemRoot ?? environment.SYSTEMROOT ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const result = await executeFile(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true, timeout, maxBuffer: 65536,
      env: { ...Object.fromEntries(Object.entries(environment).filter(([key]) => key.toUpperCase() !== "PSMODULEPATH")),
        PSModulePath: join(powershell, "..", "Modules") },
  });
  return JSON.parse(result.stdout.trim());
}

function isFourPartPeVersion(value) {
  return typeof value === "string" && /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){3}$/u.test(value) &&
    value.split(".").every(part => Number(part) <= 65535 && String(Number(part)) === part);
}

export function webViewDriverCompatibility(driverVersion, runtimeVersion) {
  for (const [kind, value] of [["driver", driverVersion], ["runtime", runtimeVersion]]) {
    if (!isFourPartPeVersion(value)) throw Object.assign(
      new Error("The WebView2 " + kind + " version is not a valid four-part PE version; no driver was attached."),
      { code: "WEBVIEW2_" + kind.toUpperCase() + "_VERSION_INVALID" });
  }
  // Microsoft requires the major, minor and build parts to match; revision may differ.
  return { driverVersion, runtimeVersion, compatible: driverVersion.split(".").slice(0, 3).join(".") ===
    runtimeVersion.split(".").slice(0, 3).join("."), requiredMatch: "major-minor-build" };
}

export async function readWebViewDriverVersion(executable, environment) {
  if (typeof executable !== "string" || !win32.isAbsolute(executable) ||
    win32.normalize(executable) !== executable || /[\0\r\n]/u.test(executable)) {
    throw new Error("Invalid Edge WebDriver executable path.");
  }
  const script = [
    "$ErrorActionPreference='Stop'",
    "$file=Get-Item -LiteralPath '" + executable.replaceAll("'", "''") + "' -Force",
    "if ($file.PSIsContainer) { throw 'A driver executable file is required' }",
    "[pscustomobject]@{ driverVersion=$file.VersionInfo.FileVersion } | ConvertTo-Json -Compress",
  ].join("\n");
  const started = performance.now();
  let value;
  try { value = await powershellJson(script, environment, 5_000); } catch (error) {
    const reason = error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "output-limit"
      : error?.code === "ETIMEDOUT" || error?.killed === true ? "timed-out"
      : error instanceof SyntaxError ? "invalid-json"
      : Number.isInteger(error?.code) ? "nonzero-exit"
      : ["ENOENT", "EACCES", "EPERM"].includes(error?.code) ? "launch-failed" : "unavailable";
    throw Object.assign(new Error("The Edge WebDriver PE version could not be read (" + reason + "); no driver was attached."),
      { code: "WEBVIEW2_DRIVER_VERSION_UNAVAILABLE", reason, probeDurationMs: Math.round(performance.now() - started) });
  }
  if (!isFourPartPeVersion(value?.driverVersion)) throw Object.assign(
    new Error("The Edge WebDriver version is not a valid four-part PE version; no driver was attached."),
    { code: "WEBVIEW2_DRIVER_VERSION_INVALID" });
  return value.driverVersion;
}

export function nativeWindowProbeTypeDefinition() {
  return String.raw`using System;
using System.Runtime.InteropServices;
public static class AcceptanceWindowProbe {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left,Top,Right,Bottom; }
  public struct PhysicalState {
    public Rect Bounds,ClientBounds,ExtendedFrameBounds;
    public uint Dpi;
    public bool ExtendedFrameAvailable;
    public int ExtendedFrameHresult;
  }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out Rect r);
  [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr h,out Rect r);
  [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr h,int attribute,out Rect r,int size);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
  public static PhysicalState ReadPhysicalBounds(IntPtr window,uint expectedOwner) {
    // This changes only this short-lived probe thread, never the target window.
    IntPtr previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
    if (previous == IntPtr.Zero) throw new InvalidOperationException("Physical window DPI context unavailable");
    try {
      uint owner;
      if (GetWindowThreadProcessId(window,out owner) == 0 || owner != expectedOwner)
        throw new InvalidOperationException("Window ownership changed");
      Rect bounds;
      if (!GetWindowRect(window,out bounds))
        throw new InvalidOperationException("Physical window rect unavailable");
      Rect clientBounds;
      if (!GetClientRect(window,out clientBounds))
        throw new InvalidOperationException("Physical client rect unavailable");
      Rect extendedFrame;
      int frameHresult = DwmGetWindowAttribute(window,9,out extendedFrame,Marshal.SizeOf(typeof(Rect)));
      uint dpi = GetDpiForWindow(window);
      if (dpi == 0) throw new InvalidOperationException("Window DPI unavailable");
      uint currentOwner;
      if (GetWindowThreadProcessId(window,out currentOwner) == 0 || currentOwner != expectedOwner)
        throw new InvalidOperationException("Window ownership changed");
      return new PhysicalState {
        Bounds = bounds, ClientBounds = clientBounds, Dpi = dpi,
        ExtendedFrameBounds = extendedFrame, ExtendedFrameHresult = frameHresult,
        ExtendedFrameAvailable = frameHresult == 0 && extendedFrame.Right > extendedFrame.Left && extendedFrame.Bottom > extendedFrame.Top
      };
    } finally {
      if (SetThreadDpiAwarenessContext(previous) == IntPtr.Zero)
        throw new InvalidOperationException("Probe DPI context restoration failed");
    }
  }
}`;
}

function nativeWindowIdentity(processId, windowId) {
  if (!Number.isSafeInteger(processId) || processId < 1 || (windowId !== undefined && (!Number.isSafeInteger(windowId) || windowId < 1))) {
    throw new Error("Invalid native window probe identity.");
  }
}

export function nativeWindowProbeFunctions(processId) {
  nativeWindowIdentity(processId);
  // Read only. No focus, move, close, broadcast or input API belongs here.
  return String.raw`
function Read-OwnedNativeWindow([IntPtr]$window) {
if ($window -eq [IntPtr]::Zero) { throw 'No owned main window' }
[uint32]$owner=0
[void][AcceptanceWindowProbe]::GetWindowThreadProcessId($window,[ref]$owner)
if ($owner -ne ${processId}) { throw 'Window ownership changed' }
$rect=[AcceptanceWindowProbe+Rect]::new()
if (-not [AcceptanceWindowProbe]::GetWindowRect($window,[ref]$rect)) { throw 'Window rect unavailable' }
$physical=[AcceptanceWindowProbe]::ReadPhysicalBounds($window,[uint32]${processId})
$extendedFrame=$null
if($physical.ExtendedFrameAvailable){$extendedFrame=@{x=$physical.ExtendedFrameBounds.Left;y=$physical.ExtendedFrameBounds.Top;width=$physical.ExtendedFrameBounds.Right-$physical.ExtendedFrameBounds.Left;height=$physical.ExtendedFrameBounds.Bottom-$physical.ExtendedFrameBounds.Top}}
[pscustomobject]@{windowId=$window.ToInt64();processId=[int]$owner;minimized=[AcceptanceWindowProbe]::IsIconic($window);maximized=[AcceptanceWindowProbe]::IsZoomed($window);visible=[AcceptanceWindowProbe]::IsWindowVisible($window);dpi=$physical.Dpi;bounds=@{x=$rect.Left;y=$rect.Top;width=$rect.Right-$rect.Left;height=$rect.Bottom-$rect.Top};unit='win32-caller-window-coordinates';physicalBounds=@{x=$physical.Bounds.Left;y=$physical.Bounds.Top;width=$physical.Bounds.Right-$physical.Bounds.Left;height=$physical.Bounds.Bottom-$physical.Bounds.Top};physicalUnit='win32-physical-pixels-per-monitor-v2';physicalClientBounds=@{x=$physical.ClientBounds.Left;y=$physical.ClientBounds.Top;width=$physical.ClientBounds.Right-$physical.ClientBounds.Left;height=$physical.ClientBounds.Bottom-$physical.ClientBounds.Top};clientUnit='win32-physical-client-pixels-per-monitor-v2';extendedFrameBounds=$extendedFrame;extendedFrameUnit='dwm-physical-screen-pixels';extendedFrameStatus=$(if($physical.ExtendedFrameAvailable){'available'}else{'unavailable'});extendedFrameHresult=$physical.ExtendedFrameHresult}|ConvertTo-Json -Depth 3 -Compress
}
`;
}

export function nativeWindowProbeScript(processId, windowId) {
  nativeWindowIdentity(processId, windowId);
  return [
    "$ErrorActionPreference='Stop'",
    "Add-Type -TypeDefinition @'", nativeWindowProbeTypeDefinition(), "'@",
    nativeWindowProbeFunctions(processId),
    "$window=" + (windowId === undefined ? `(Get-Process -Id ${processId}).MainWindowHandle` : `[IntPtr]::new(${windowId})`),
    "Read-OwnedNativeWindow $window",
  ].join("\n");
}

export function nativeWindowProbeFailure(error, elapsedMs, validationReason) {
  const reason = ["invalid-shape", "identity-mismatch"].includes(validationReason) ? validationReason
    : error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "output-limit"
    : error?.code === "ETIMEDOUT" || error?.killed === true ? "timed-out"
    : error instanceof SyntaxError ? "invalid-json"
    : Number.isInteger(error?.code) ? "nonzero-exit"
    : ["ENOENT", "EACCES", "EPERM"].includes(error?.code) ? "launch-failed" : "unavailable";
  const probeDurationMs = Number.isFinite(elapsedMs) ? Math.max(0, Math.round(elapsedMs)) : 0;
  const probeExitCode = reason === "nonzero-exit" && Number.isSafeInteger(error?.code) ? error.code : undefined;
  return Object.assign(new Error("The owned native window state could not be verified. (" + reason + ", " + probeDurationMs + " ms" +
    (probeExitCode === undefined ? "" : ", exit " + probeExitCode) + ")"), {
    code: "NATIVE_WINDOW_PROBE_" + reason.replaceAll("-", "_").toUpperCase(),
    reason, probeDurationMs, ...(probeExitCode === undefined ? {} : { probeExitCode }),
  });
}

export async function readNativeWindow(processId, environment, windowId) {
  const started = performance.now();
  let value;
  try { value = await powershellJson(nativeWindowProbeScript(processId,windowId),environment,8_000);
  } catch (error) {
    throw nativeWindowProbeFailure(error, performance.now() - started);
  }
  return validateNativeWindow(value, processId, windowId, performance.now() - started);
}

export function validateNativeWindow(value, processId, windowId, elapsedMs) {
  if (!Number.isSafeInteger(value?.processId) || value.processId < 1 || !Number.isSafeInteger(value.windowId) || value.windowId < 1) {
    throw nativeWindowProbeFailure(undefined, elapsedMs, "invalid-shape");
  }
  if (value.processId !== processId || (windowId !== undefined && value.windowId !== windowId)) {
    throw nativeWindowProbeFailure(undefined, elapsedMs, "identity-mismatch");
  }
  const validBounds = (bounds, allowEmpty = false) => ["x", "y", "width", "height"].every(key => Number.isSafeInteger(bounds?.[key])) &&
    bounds.width >= (allowEmpty ? 0 : 1) && bounds.height >= (allowEmpty ? 0 : 1);
  const validFrame = Number.isSafeInteger(value?.extendedFrameHresult) && value.extendedFrameUnit === "dwm-physical-screen-pixels" &&
    ((value.extendedFrameStatus === "available" && value.extendedFrameHresult === 0 && validBounds(value.extendedFrameBounds)) ||
     (value.extendedFrameStatus === "unavailable" && value.extendedFrameBounds === null));
  if (typeof value.minimized==="boolean"&&typeof value.maximized==="boolean"&&
    typeof value.visible==="boolean"&&Number.isSafeInteger(value.dpi)&&value.dpi>0&&validBounds(value.bounds)&&validBounds(value.physicalBounds)&&
    value.unit==="win32-caller-window-coordinates"&&value.physicalUnit==="win32-physical-pixels-per-monitor-v2"&&
    validBounds(value.physicalClientBounds,value.minimized===true)&&value.physicalClientBounds.x===0&&value.physicalClientBounds.y===0&&
    value.clientUnit==="win32-physical-client-pixels-per-monitor-v2"&&validFrame) return value;
  throw nativeWindowProbeFailure(undefined, elapsedMs, "invalid-shape");
}

export async function verifyOwnedWebView2(processId, debugPort, profile, environment, expected) {
  let proof;
  const started = performance.now();
  try {
    proof = await powershellJson(ownershipProbeScript(processId, debugPort, profile, expected), environment);
  } catch (error) {
    // Keep only an allowlisted cause category; raw command lines/stderr stay private.
    throw ownershipProbeFailure(error, performance.now() - started);
  }
  if (proof?.owned === true && proof.profileMatches === true && proof.profileLayout === "webview2-ebwebview"
    && Number.isInteger(proof.browserProcessId)
    && Array.isArray(proof.processes) && proof.processes.some((entry) => entry.processId === processId)) {
    return { ...proof, probeDurationMs: Math.round(performance.now() - started) };
  }
  const reasons = new Set(["not-loopback", "ambiguous-owner", "foreign-debugger", "not-webview2", "profile-unavailable", "foreign-profile", "app-identity", "process-bound"]);
  const reason = reasons.has(proof?.failure) ? proof.failure : "invalid-proof";
  throw Object.assign(new Error(`WebView2 ownership was rejected (${reason}); no driver was attached.`), {
    code: `WEBVIEW2_${reason.replaceAll("-", "_").toUpperCase()}`,
  });
}

export async function waitForOwnedProcessesExit(processes, environment) {
  if (!Array.isArray(processes) || processes.length === 0 || processes.length > 128
    || processes.some((entry) => !Number.isInteger(entry.processId) || entry.processId < 1
      || typeof entry.startedAt !== "string" || !/^[0-9T:.+Z-]+$/u.test(entry.startedAt))) {
    return { exited: false, reason: "missing-identities" };
  }
  const records = processes.map((entry) => `[pscustomobject]@{processId=${entry.processId};startedAt='${entry.startedAt}'}`).join(",");
  const processFilter = processes.map((entry) => `ProcessId=${entry.processId}`).join(" OR ");
  try {
    return await powershellJson(String.raw`
$ErrorActionPreference='Stop'
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1')
Import-Module (Join-Path $PSHOME 'Modules\CimCmdlets\CimCmdlets.psd1')
$identities=@(${records})
$deadline=[DateTime]::UtcNow.AddSeconds(10)
do {
  $remaining=0
  $currentById=@{}
  @(Get-CimInstance Win32_Process -Filter '${processFilter}' -Property ProcessId,CreationDate) | ForEach-Object {
    $currentById[[int]$_.ProcessId]=$_
  }
  foreach ($identity in $identities) {
    $entry=$currentById[[int]$identity.processId]
    if ($null -eq $entry) { continue }
    if ($entry.CreationDate.ToUniversalTime().ToString('o') -ne $identity.startedAt) {
      [pscustomobject]@{exited=$false;reason='identity-changed'} | ConvertTo-Json -Compress
      exit 0
    }
    $remaining++
  }
  if ($remaining -eq 0) { break }
  Start-Sleep -Milliseconds 100
} while ([DateTime]::UtcNow -lt $deadline)
[pscustomobject]@{exited=($remaining -eq 0);reason=$(if ($remaining -eq 0) {'exited'} else {'still-running'})} | ConvertTo-Json -Compress
`, environment, 60_000);
  } catch (error) {
    return { exited: false, reason: "verification-unavailable", code: error?.code ?? "unavailable" };
  }
}

export async function unusedLoopbackPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

export async function startWebViewDriver(executable, debuggerAddress, environment, signal) {
  if (!/^127\.0\.0\.1:\d+$/u.test(debuggerAddress)) throw new Error("A loopback WebView2 address is required.");
  const port = await unusedLoopbackPort();
  const child = spawn(executable, [`--port=${port}`, "--allowed-ips=127.0.0.1", "--silent"], {
    shell: false, windowsHide: true, stdio: "ignore", env: environment,
  });
  const readLifecycle = observeDriverProcess(child);
  let launchError;
  child.on("error", (error) => { launchError = error; });
  const origin = `http://127.0.0.1:${port}`;
  let sessionId;
  async function stopDriver() {
    return await stopOwnedAcceptanceChild(child, readLifecycle);
  }
  const transport = createWebDriverTransport({ origin, signal, readLifecycle });
  const request = transport.request;
  try {
    const deadline = Date.now() + 10_000;
    while (true) {
      if (launchError || child.exitCode !== null) throw new Error("Edge WebDriver could not start.");
      try { if ((await request("/status")).ready) break; } catch { /* startup only */ }
      if (Date.now() >= deadline) throw new Error("Edge WebDriver did not become ready.");
      await delay(100);
    }
    const session = await request("/session", "POST", {
      capabilities: { alwaysMatch: {
        browserName: "webview2",
        "ms:loggingPrefs": { browser: "ALL" },
        "ms:edgeOptions": { debuggerAddress },
      } },
    });
    sessionId = session.sessionId;
    if (typeof sessionId !== "string" || !sessionId) throw new Error("WebView2 session identity is unavailable.");
    return {
      capabilities: session.capabilities,
      transportDiagnostics: transport.snapshot,
      observeFirstTransportFailure: transport.observeFirstFailure,
      probeTransportStatus: transport.probeStatus,
      command: (path, method = "GET", body) => request(`/session/${encodeURIComponent(sessionId)}${path}`, method, body),
      async close() {
        await request(`/session/${encodeURIComponent(sessionId)}`, "DELETE").catch(() => {});
        return await stopDriver();
      },
    };
  } catch (error) {
    try { error.driverExitObservation = await stopDriver(); }
    catch (cleanupError) {
      throw Object.assign(new Error("Edge WebDriver startup failed and its owned child exit was not verified."),
        { driverExitObservation: cleanupError.childExitObservation });
    }
    throw error;
  }
}
