import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { filePaths } from "./task-attachment-files.js";

const execute = promisify(execFile);
const READ_FILE_DROP = [
  "$ErrorActionPreference='Stop'",
  "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)",
  "Add-Type -AssemblyName System.Windows.Forms",
  "$paths=@()",
  "if([Windows.Forms.Clipboard]::ContainsFileDropList()) {",
  " $items=[Windows.Forms.Clipboard]::GetFileDropList()",
  " if($items.Count -gt 8){throw 'File count exceeds limit'}",
  " $paths=@($items)",
  "}",
  "[pscustomobject]@{paths=$paths}|ConvertTo-Json -Depth 3 -Compress",
].join("\n");

/** Windows FileDrop is CF_HDROP; text, HTML and renderer File.path are never guessed as paths. */
export async function readClipboardFilePaths(): Promise<string[]> {
  if (process.platform !== "win32") return [];
  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== "psmodulepath")),
    PSModulePath: join(powershell, "..", "Modules") };
  try {
    const result = await execute(powershell, ["-NoProfile", "-STA", "-NonInteractive", "-Command", READ_FILE_DROP],
      { env, windowsHide: true, timeout: 8000, maxBuffer: 1_048_576 });
    const paths = (JSON.parse(result.stdout.trim()) as { paths?: unknown }).paths;
    if (Array.isArray(paths) && paths.length === 0) return [];
    return filePaths(paths);
  } catch { throw new Error("无法读取剪贴板中的文件引用，或一次选择超过 8 个文件；请重新复制后重试。"); }
}
