// A bounded Windows tray notification; no resident helper and no foreground window.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { windowsPowerShellEnvironment } from "./windows-powershell-environment.mjs";

export function notifyMaintenanceFailure() {
  if (process.platform !== "win32") return;
  const script = String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$notice=[Windows.Forms.NotifyIcon]::new()
try {
  $notice.Icon=[Drawing.SystemIcons]::Error
  $notice.Visible=$true
  $notice.BalloonTipTitle='Sovereign 更新恢复需要处理'
  $notice.BalloonTipText='SO 更新未能自动恢复，请查看维护状态。'
  $notice.BalloonTipIcon=[Windows.Forms.ToolTipIcon]::Error
  $notice.ShowBalloonTip(10000)
  [Console]::Write('notification-requested')
  Start-Sleep -Seconds 10
} finally {$notice.Dispose()}
`;
  const result = spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { env: windowsPowerShellEnvironment(), windowsHide: true, encoding: "utf8", timeout: 20000, maxBuffer: 8192 });
  // Keep the worker's Job alive while the notification is displayed.
  if(result.status!==0||result.error||result.stdout!=="notification-requested")
    throw Object.assign(new Error("MAINTENANCE_NOTIFICATION_FAILED"),{code:"MAINTENANCE_NOTIFICATION_FAILED"});
}
