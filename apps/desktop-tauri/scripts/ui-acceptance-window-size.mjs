import { execFile } from "node:child_process";
import { join, win32 } from "node:path";
import { promisify } from "node:util";
import { nativeWindowProbeTypeDefinition } from "./ui-acceptance-webdriver.mjs";

const executeFile = promisify(execFile);
const failureCodes = new Set([
  "invalid-identity", "process-unavailable", "process-exited", "window-owner-changed",
  "missing-process-identity", "process-identity-changed", "executable-mismatch",
  "dpi-context-unavailable", "dpi-context-restore-failed", "window-not-normal",
  "invalid-size", "invalid-nonclient-bounds", "resize-rejected", "client-size-mismatch",
  "window-state-changed", "window-not-visible-minimized", "restore-not-observed",
  "process-handle-close-failed",
]);

export function ownedWindowOperationTypeDefinition() {
  return nativeWindowProbeTypeDefinition() + "\n" + String.raw`
public static class AcceptanceOwnedWindowOperation {
  public struct Change {
    public AcceptanceWindowProbe.PhysicalState Before,After;
    public bool VisibleBefore,VisibleAfter,MinimizedBefore,MinimizedAfter,MaximizedBefore,MaximizedAfter;
  }
  [System.Runtime.InteropServices.DllImport("kernel32.dll")]
  private static extern System.IntPtr OpenProcess(uint access,bool inherit,uint processId);
  [System.Runtime.InteropServices.DllImport("kernel32.dll")]
  private static extern uint GetProcessId(System.IntPtr process);
  [System.Runtime.InteropServices.DllImport("kernel32.dll")]
  private static extern uint WaitForSingleObject(System.IntPtr handle,uint milliseconds);
  [System.Runtime.InteropServices.DllImport("kernel32.dll")]
  public static extern bool CloseHandle(System.IntPtr handle);
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  private static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr value);
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  private static extern bool SetWindowPos(System.IntPtr window,System.IntPtr after,int x,int y,int width,int height,uint flags);
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  private static extern bool ShowWindow(System.IntPtr window,int command);
  private static void Refuse(string code) { throw new System.InvalidOperationException(code); }
  public static System.IntPtr OpenIdentity(uint processId) {
    // PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE; never termination rights.
    System.IntPtr handle = OpenProcess(0x00101000,false,processId);
    if (handle == System.IntPtr.Zero) Refuse("process-unavailable");
    if (GetProcessId(handle) != processId || WaitForSingleObject(handle,0) != 258) {
      CloseHandle(handle);
      Refuse("process-exited");
    }
    return handle;
  }
  private static void Guard(System.IntPtr process,uint expectedProcess,System.IntPtr window) {
    if (GetProcessId(process) != expectedProcess || WaitForSingleObject(process,0) != 258)
      Refuse("process-exited");
    uint owner;
    if (AcceptanceWindowProbe.GetWindowThreadProcessId(window,out owner) == 0 || owner != expectedProcess)
      Refuse("window-owner-changed");
  }
  private static Change Before(System.IntPtr process,uint owner,System.IntPtr window) {
    Guard(process,owner,window);
    return new Change {
      Before = AcceptanceWindowProbe.ReadPhysicalBounds(window,owner),
      VisibleBefore = AcceptanceWindowProbe.IsWindowVisible(window),
      MinimizedBefore = AcceptanceWindowProbe.IsIconic(window),
      MaximizedBefore = AcceptanceWindowProbe.IsZoomed(window)
    };
  }
  private static Change After(Change change,System.IntPtr process,uint owner,System.IntPtr window) {
    Guard(process,owner,window);
    change.After = AcceptanceWindowProbe.ReadPhysicalBounds(window,owner);
    change.VisibleAfter = AcceptanceWindowProbe.IsWindowVisible(window);
    change.MinimizedAfter = AcceptanceWindowProbe.IsIconic(window);
    change.MaximizedAfter = AcceptanceWindowProbe.IsZoomed(window);
    return change;
  }
  public static Change Resize(System.IntPtr process,uint owner,System.IntPtr window,int width,int height) {
    System.IntPtr previous = SetThreadDpiAwarenessContext(new System.IntPtr(-4));
    if (previous == System.IntPtr.Zero) Refuse("dpi-context-unavailable");
    try {
      Change change = Before(process,owner,window);
      if (change.MinimizedBefore || change.MaximizedBefore) Refuse("window-not-normal");
      if (width < 1 || width > 16384 || height < 1 || height > 16384) Refuse("invalid-size");
      int targetWidth = checked((int)System.Math.Round(width * (double)change.Before.Dpi / 96,System.MidpointRounding.AwayFromZero));
      int targetHeight = checked((int)System.Math.Round(height * (double)change.Before.Dpi / 96,System.MidpointRounding.AwayFromZero));
      int horizontalFrame = (change.Before.Bounds.Right - change.Before.Bounds.Left) - (change.Before.ClientBounds.Right - change.Before.ClientBounds.Left);
      int verticalFrame = (change.Before.Bounds.Bottom - change.Before.Bounds.Top) - (change.Before.ClientBounds.Bottom - change.Before.ClientBounds.Top);
      if (horizontalFrame < 0 || verticalFrame < 0) Refuse("invalid-nonclient-bounds");
      Guard(process,owner,window);
      if (AcceptanceWindowProbe.IsIconic(window) || AcceptanceWindowProbe.IsZoomed(window)) Refuse("window-not-normal");
      // SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER.
      // This is test setup, never drag evidence; no show/hide or focus API is used.
      if (!SetWindowPos(window,System.IntPtr.Zero,0,0,checked(targetWidth + horizontalFrame),checked(targetHeight + verticalFrame),0x0216))
        Refuse("resize-rejected");
      change = After(change,process,owner,window);
      if (change.After.Dpi != change.Before.Dpi ||
          change.After.ClientBounds.Right - change.After.ClientBounds.Left != targetWidth ||
          change.After.ClientBounds.Bottom - change.After.ClientBounds.Top != targetHeight)
        Refuse("client-size-mismatch");
      if (change.After.Bounds.Left != change.Before.Bounds.Left || change.After.Bounds.Top != change.Before.Bounds.Top ||
          change.VisibleAfter != change.VisibleBefore || change.MinimizedAfter || change.MaximizedAfter)
        Refuse("window-state-changed");
      return change;
    } finally {
      if (SetThreadDpiAwarenessContext(previous) == System.IntPtr.Zero) Refuse("dpi-context-restore-failed");
    }
  }
  public static Change Restore(System.IntPtr process,uint owner,System.IntPtr window) {
    System.IntPtr previous = SetThreadDpiAwarenessContext(new System.IntPtr(-4));
    if (previous == System.IntPtr.Zero) Refuse("dpi-context-unavailable");
    try {
      Change change = Before(process,owner,window);
      if (!change.VisibleBefore || !change.MinimizedBefore) Refuse("window-not-visible-minimized");
      Guard(process,owner,window);
      if (!AcceptanceWindowProbe.IsWindowVisible(window) || !AcceptanceWindowProbe.IsIconic(window))
        Refuse("window-not-visible-minimized");
      // SW_SHOWNOACTIVATE; return value describes previous visibility, not success.
      ShowWindow(window,4);
      change = After(change,process,owner,window);
      if (change.MinimizedAfter || !change.VisibleAfter) Refuse("restore-not-observed");
      return change;
    } finally {
      if (SetThreadDpiAwarenessContext(previous) == System.IntPtr.Zero) Refuse("dpi-context-restore-failed");
    }
  }
}`;
}

export function ownedWindowOperationFunctions() {
  return String.raw`
function Convert-OwnedWindowMeasurement($state,[bool]$visible,[bool]$minimized,[bool]$maximized) {
  [pscustomobject]@{
    dpi=[int]$state.Dpi
    physicalBounds=@{x=$state.Bounds.Left;y=$state.Bounds.Top;width=$state.Bounds.Right-$state.Bounds.Left;height=$state.Bounds.Bottom-$state.Bounds.Top}
    physicalUnit='win32-physical-pixels-per-monitor-v2'
    physicalClientBounds=@{x=$state.ClientBounds.Left;y=$state.ClientBounds.Top;width=$state.ClientBounds.Right-$state.ClientBounds.Left;height=$state.ClientBounds.Bottom-$state.ClientBounds.Top}
    clientUnit='win32-physical-client-pixels-per-monitor-v2'
    visible=$visible;minimized=$minimized;maximized=$maximized
  }
}
function Invoke-OwnedWindowOperation([int]$ExpectedProcessId,[string]$ExpectedStartedAt,[string]$ExpectedExecutable,[long]$WindowId,[string]$Operation,[int]$Width=0,[int]$Height=0) {
  if($ExpectedProcessId -lt 1 -or $WindowId -lt 1 -or $Operation -notin @('resize','restore')) {throw 'invalid-identity'}
  $processHandle=[AcceptanceOwnedWindowOperation]::OpenIdentity([uint32]$ExpectedProcessId)
  try {
    Import-Module (Join-Path $PSHOME 'Modules\CimCmdlets\CimCmdlets.psd1') -ErrorAction Stop
    $identities=@(Get-CimInstance Win32_Process -Filter ("ProcessId="+$ExpectedProcessId) -Property ProcessId,CreationDate,ExecutablePath -ErrorAction Stop)
    if($identities.Count -ne 1) {throw 'missing-process-identity'}
    $identity=$identities[0]
    if($identity.CreationDate.ToUniversalTime().ToString('o') -cne $ExpectedStartedAt) {throw 'process-identity-changed'}
    if([string]::IsNullOrWhiteSpace($identity.ExecutablePath) -or
       -not [string]::Equals([IO.Path]::GetFullPath($identity.ExecutablePath),$ExpectedExecutable,[StringComparison]::OrdinalIgnoreCase)) {throw 'executable-mismatch'}
    $window=[IntPtr]::new($WindowId)
    if($Operation -eq 'resize') {
      $change=[AcceptanceOwnedWindowOperation]::Resize($processHandle,[uint32]$ExpectedProcessId,$window,$Width,$Height)
    } else {
      $change=[AcceptanceOwnedWindowOperation]::Restore($processHandle,[uint32]$ExpectedProcessId,$window)
    }
    [pscustomobject]@{ok=$true;operation=$Operation;processId=$ExpectedProcessId;windowId=$WindowId;startedAt=$ExpectedStartedAt
      before=(Convert-OwnedWindowMeasurement $change.Before $change.VisibleBefore $change.MinimizedBefore $change.MaximizedBefore)
      after=(Convert-OwnedWindowMeasurement $change.After $change.VisibleAfter $change.MinimizedAfter $change.MaximizedAfter)
      requested=@{width=$Width;height=$Height;unit='native-logical-client-pixels'}
      input='owned-win32-window-api';setupOnly=$true;activationRequested=$false
    }
  } finally {
    if(-not [AcceptanceOwnedWindowOperation]::CloseHandle($processHandle)) {throw 'process-handle-close-failed'}
  }
}
`;
}

function validate(options, operation) {
  const { processId, startedAt, executable, windowId, width, height } = options ?? {};
  if (!Number.isSafeInteger(processId) || processId < 1 || processId > 2147483647 ||
      !Number.isSafeInteger(windowId) || windowId < 1 ||
      typeof startedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/u.test(startedAt) ||
      !Number.isFinite(Date.parse(startedAt)) ||
      typeof executable !== "string" || !win32.isAbsolute(executable) || win32.normalize(executable) !== executable ||
      /[\0\r\n]/u.test(executable) || !["resize", "restore"].includes(operation)) {
    throw new Error("Invalid owned native window identity.");
  }
  if (operation === "resize" && [width, height].some(value => !Number.isSafeInteger(value) || value < 1 || value > 16384)) {
    throw new Error("Invalid native logical client size.");
  }
}

export function ownedWindowOperationScript(options, operation) {
  validate(options, operation);
  const quote = value => "'" + value.replaceAll("'", "''") + "'";
  return [
    "$ErrorActionPreference='Stop'",
    "try {",
    "Add-Type -TypeDefinition @'",
    ownedWindowOperationTypeDefinition(),
    "'@",
    ownedWindowOperationFunctions(),
    "Invoke-OwnedWindowOperation -ExpectedProcessId " + options.processId +
      " -ExpectedStartedAt " + quote(options.startedAt) + " -ExpectedExecutable " + quote(options.executable) +
      " -WindowId " + options.windowId + " -Operation " + quote(operation) +
      (operation === "resize" ? " -Width " + options.width + " -Height " + options.height : "") +
      " | ConvertTo-Json -Depth 6 -Compress",
    "} catch {",
    "  $exception=$_.Exception; while($null -ne $exception.InnerException){$exception=$exception.InnerException}",
    "  $allowed=@(" + [...failureCodes].map(quote).join(",") + ")",
    "  $code=if($allowed -ccontains $exception.Message){$exception.Message}else{'operation-unavailable'}",
    "  [pscustomobject]@{ok=$false;code=$code}|ConvertTo-Json -Compress",
    "}",
  ].join("\n");
}

async function operate(options, operation) {
  const script = ownedWindowOperationScript(options, operation);
  const environment = options.environment;
  if (!environment || typeof environment !== "object") throw new Error("Native window environment is required.");
  const executable = join(environment.SystemRoot ?? environment.SYSTEMROOT ?? "C:\\Windows",
    "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  let result;
  const started = performance.now();
  try {
    const output = await executeFile(executable, ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true, timeout: 60_000, maxBuffer: 65536,
      env: { ...Object.fromEntries(Object.entries(environment).filter(([key]) => key.toUpperCase() !== "PSMODULEPATH")),
        PSModulePath: join(executable, "..", "Modules") },
    });
    result = JSON.parse(output.stdout.trim());
  } catch (cause) {
    const code = cause instanceof SyntaxError ? "invalid-json" : cause?.code ?? "unavailable";
    throw new Error("The owned native window operation could not be verified (" + code + ", " +
      Math.round(performance.now() - started) + " ms).", { cause });
  }
  if (result?.ok !== true) {
    const code = failureCodes.has(result?.code) ? result.code : "operation-unavailable";
    throw Object.assign(new Error("The owned native window operation was rejected (" + code + ")."), { code });
  }
  if (result.operation !== operation || result.processId !== options.processId || result.windowId !== options.windowId ||
      result.startedAt !== options.startedAt || result.setupOnly !== true || result.activationRequested !== false) {
    throw new Error("The owned native window operation returned invalid evidence.");
  }
  return { ...result, durationMs: Math.round(performance.now() - started) };
}

/** Matrix setup only: exact native client pixels, no movement, activation or drag claim. */
export const resizeOwnedWindowContent = options => operate(options, "resize");

/** Automation setup after the real Minimize test; never counted as a Restore button action. */
export const restoreOwnedMinimizedWindow = options => operate(options, "restore");
