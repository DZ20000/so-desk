import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { MaintenanceError, maintenanceLocalPath } from "@sovereign/update-core";
const execute = promisify(execFile);
const ACL_CHECK = [
  "$ErrorActionPreference = 'Stop'",
  "$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()",
  "$sid = $identity.User.Value",
  "if ($sid -in @('S-1-5-18','S-1-5-19','S-1-5-20')) { throw 'A current user is required.' }",
  "$paths = @($env:SCR_MAINTENANCE_STATE_DIRECTORY, (Join-Path $env:SCR_MAINTENANCE_STATE_DIRECTORY 'config.json'))",
  "foreach ($path in $paths) {",
  "$acl = Get-Acl -LiteralPath $path",
  "$owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value",
  "if ($owner -ne $sid) { throw 'The maintenance directory has another owner.' }",
  "$allowed = @($sid, 'S-1-5-18', 'S-1-5-32-544')",
  "foreach ($rule in $acl.Access) {",
  "  if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -notin $allowed) { throw 'The maintenance directory grants another user access.' }",
  "}",
  "}",
  "[Console]::Write($sid)",
].join("\n");
/** Verify OS ownership and ACLs; this does not elevate, install a service, or change permissions. */
export async function verifyUpgradeHostCurrentUser(directoryInput: string): Promise<string> {
  const directory = maintenanceLocalPath(directoryInput), info = await lstat(directory), canonical = await realpath(directory);
  const same = process.platform === "win32" ? canonical.toLowerCase() === resolve(directory).toLowerCase() : canonical === resolve(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || !same) throw new MaintenanceError("UNSAFE_PATH", "Maintenance state must be a real current-user directory.");
  if (process.platform !== "win32") {
    const uid = process.getuid?.();
    if (uid === undefined || info.uid !== uid || (info.mode & 0o077) !== 0) throw new MaintenanceError("OWNER_MISMATCH", "Maintenance state permissions are not private to the current user.");
    return "uid:" + uid;
  }
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (systemRoot === undefined) throw new MaintenanceError("OWNER_MISMATCH", "Windows current-user verification is unavailable.");
  const executable = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const environment: NodeJS.ProcessEnv = { SystemRoot: systemRoot, WINDIR: systemRoot, SCR_MAINTENANCE_STATE_DIRECTORY: directory };
  try {
    const result = await execute(executable, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(ACL_CHECK, "utf16le").toString("base64")],
      { windowsHide: true, timeout: 10_000, maxBuffer: 4096, env: environment });
    const owner = result.stdout.trim();
    if (!/^S-1-(?:\d+-)*\d+$/u.test(owner)) throw new Error("Invalid owner identity.");
    return owner;
  } catch { throw new MaintenanceError("OWNER_MISMATCH", "Maintenance state must be owned by the current user and grant no other standard user access."); }
}
