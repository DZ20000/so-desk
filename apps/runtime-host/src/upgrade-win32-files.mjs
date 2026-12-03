// Fixed Win32 file operations; callers supply only paths from a locally pinned image plan.
import { spawnSync } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { requireImage } from "./upgrade-image.mjs";
const quote = value => { requireImage(typeof value === "string" && isAbsolute(value) && !/[\0\r\n]/u.test(value), "INVALID_ATOMIC_PATH"); return "'" + value.replaceAll("'", "''") + "'"; };
function invoke(method, target, source, backup) {
  requireImage(process.platform === "win32", "WINDOWS_REQUIRED");
  const command = method === "replace" ? "[MaintenanceFileNative]::ReplaceFileW(" + quote(target) + "," + quote(source) + "," + quote(backup) + ",0,[IntPtr]::Zero,[IntPtr]::Zero)"
    : "[MaintenanceFileNative]::MoveFileW(" + quote(source) + "," + quote(target) + ")";
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class MaintenanceFileNative { [DllImport(\"kernel32.dll\", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)] [return: MarshalAs(UnmanagedType.Bool)] public static extern bool ReplaceFileW(string target, string replacement, string backup, uint flags, IntPtr exclude, IntPtr reserved); [DllImport(\"kernel32.dll\", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)] [return: MarshalAs(UnmanagedType.Bool)] public static extern bool MoveFileW(string source, string destination); }'",
    "$ok = " + command,
    "$code = if ($ok) { 0 } else { [Runtime.InteropServices.Marshal]::GetLastWin32Error() }",
    "[pscustomobject]@{ok=$ok;errorCode=$code} | ConvertTo-Json -Compress",
  ].join("\n");
  const result = spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { encoding: "utf8", windowsHide: true, shell: false, timeout: 30_000, maxBuffer: 32768 });
  requireImage(result.status === 0 && !result.error, "ATOMIC_FILE_HELPER_FAILED");
  let value; try { value = JSON.parse(result.stdout); } catch { requireImage(false, "ATOMIC_FILE_HELPER_INVALID"); }
  if (value.ok !== true) throw Object.assign(new Error("ATOMIC_FILE_OPERATION_FAILED"), { code: "ATOMIC_FILE_OPERATION_FAILED", win32Error: value.errorCode });
}
export const replaceImageFile = (target, source, backup) => invoke("replace", target, source, backup);
export const moveImageFile = (source, target) => invoke("move", target, source, null);
