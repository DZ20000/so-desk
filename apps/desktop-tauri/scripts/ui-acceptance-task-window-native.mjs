import { execFile } from "node:child_process";
import { join, win32 } from "node:path";
import { promisify } from "node:util";
import { requireValue } from "./ui-acceptance-browser.mjs";
import { nativeWindowProbeFunctions, nativeWindowProbeTypeDefinition, validateNativeWindow } from "./ui-acceptance-webdriver.mjs";

const executeFile = promisify(execFile);

/** Read only: app HWNDs share the verified main window class; Tao/IME helper windows do not. */
export async function readOwnedTaskWindowInventory({ processId, mainWindowId, processProof, executable, environment, signal }) {
  const identity = processProof?.processes?.find(entry => entry.processId === processId);
  requireValue(processProof?.owned === true && processProof.profileMatches === true && identity &&
    Number.isSafeInteger(processId) && processId > 0 && Number.isSafeInteger(mainWindowId) && mainWindowId > 0 &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/u.test(identity.startedAt) &&
    typeof executable === "string" && win32.isAbsolute(executable) && win32.normalize(executable) === executable &&
    !/[\0\r\n]/u.test(executable), "Task window inventory requires verified process identity.");
  const quote = value => value.replaceAll("'", "''");
  const script = [
    "$ErrorActionPreference='Stop'",
    "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)",
    "Import-Module (Join-Path $PSHOME 'Modules\\CimCmdlets\\CimCmdlets.psd1')",
    "function Assert-InventoryIdentity {",
    "$p=Get-CimInstance Win32_Process -Filter 'ProcessId=" + processId + "' -Property ProcessId,CreationDate,ExecutablePath",
    "if($null-eq$p -or $p.CreationDate.ToUniversalTime().ToString('o')-cne'" + quote(identity.startedAt) +
      "' -or -not[string]::Equals($p.ExecutablePath,'" + quote(executable) +
      "',[StringComparison]::OrdinalIgnoreCase)){throw 'Owned window process identity changed'}",
    "}",
    "Assert-InventoryIdentity",
    "Add-Type -TypeDefinition @'",
    nativeWindowProbeTypeDefinition(),
    "public static class AcceptanceTaskWindowInventory {",
    " private delegate bool EnumWindow(System.IntPtr window,System.IntPtr data);",
    " [System.Runtime.InteropServices.DllImport(\"user32.dll\")] private static extern bool EnumWindows(EnumWindow callback,System.IntPtr data);",
    " [System.Runtime.InteropServices.DllImport(\"user32.dll\",CharSet=System.Runtime.InteropServices.CharSet.Unicode)] private static extern int GetWindowText(System.IntPtr window,System.Text.StringBuilder text,int length);",
    " [System.Runtime.InteropServices.DllImport(\"user32.dll\",CharSet=System.Runtime.InteropServices.CharSet.Unicode)] private static extern int GetClassName(System.IntPtr window,System.Text.StringBuilder text,int length);",
    " private static string WindowClass(System.IntPtr window) { var text=new System.Text.StringBuilder(256); if(GetClassName(window,text,text.Capacity)==0)throw new System.InvalidOperationException(\"Owned window class unavailable\"); return text.ToString(); }",
    " public static long[] Windows(uint owner,long mainWindowId) {",
    "  var main=new System.IntPtr(mainWindowId);uint mainOwner;AcceptanceWindowProbe.GetWindowThreadProcessId(main,out mainOwner);",
    "  if(mainOwner!=owner)throw new System.InvalidOperationException(\"Main window ownership changed\");",
    "  var mainClass=WindowClass(main);",
    "  var found=new System.Collections.Generic.List<long>();",
    "  EnumWindows(delegate(System.IntPtr w,System.IntPtr ignored) { uint actual; AcceptanceWindowProbe.GetWindowThreadProcessId(w,out actual);",
    "   if(actual==owner && AcceptanceWindowProbe.IsWindowVisible(w) && WindowClass(w)==mainClass)found.Add(w.ToInt64()); return found.Count<=16; },System.IntPtr.Zero);",
    "  if(found.Count>16)throw new System.InvalidOperationException(\"Owned window count exceeded\"); return found.ToArray();",
    " }",
    " public static string Title(System.IntPtr window) { var text=new System.Text.StringBuilder(1024);GetWindowText(window,text,text.Capacity);return text.ToString(); }",
    "}",
    "'@",
    nativeWindowProbeFunctions(processId),
    "$rows=@([AcceptanceTaskWindowInventory]::Windows([uint32]" + processId + ",[long]" + mainWindowId + ")|ForEach-Object {",
    " $w=[IntPtr]::new($_);$v=Read-OwnedNativeWindow $w|ConvertFrom-Json",
    " [pscustomobject]@{title=[AcceptanceTaskWindowInventory]::Title($w);native=$v}",
    "})",
    "Assert-InventoryIdentity",
    "[pscustomobject]@{windows=$rows}|ConvertTo-Json -Depth 8 -Compress",
  ].join("\n");
  const powershell = join(environment.SystemRoot ?? environment.SYSTEMROOT ?? "C:\\Windows",
    "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const result = await executeFile(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true, timeout: 15_000, maxBuffer: 65536, signal,
    env: { ...Object.fromEntries(Object.entries(environment).filter(([key]) => key.toUpperCase() !== "PSMODULEPATH")),
      PSModulePath: join(powershell, "..", "Modules") },
  });
  const value = JSON.parse(result.stdout.trim());
  requireValue(Array.isArray(value.windows) && value.windows.length > 0 && value.windows.length <= 9,
    "Owned Task window inventory is invalid.");
  return value.windows.map(entry => {
    requireValue(typeof entry.title === "string" && entry.title.length <= 1024, "Owned Task window title is invalid.");
    return { title: entry.title, native: validateNativeWindow(entry.native, processId, undefined, 0) };
  });
}
