import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import { z } from "zod";
import type { NativeConversationAvailability } from "./conversation-continuation.js";

const identifier = z.string().min(1).max(256).refine(value =>
  value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value));
const contextSchema = z.object({
  pipePath: z.string().regex(/^\\\\\.\\pipe\\codex-app-tools-[0-9a-f-]{36}$/iu),
  callerThreadId: identifier,
  callerHostId: identifier.optional(),
}).strict();
export type NativeConversationContext = z.infer<typeof contextSchema>;

export class NativeConversationAccessError extends Error {
  constructor(readonly availability: "unpaired" | "unknown", message: string) { super(message); }
}

/** Fixed per-user metadata, never a remotely supplied path or executable. */
export function nativeConversationContextPath(environment: NodeJS.ProcessEnv): string {
  return join(environment.LOCALAPPDATA ?? join(environment.USERPROFILE ?? homedir(), "AppData", "Local"),
    "Sovereign Code Runtime", "codex-host.json");
}

export async function nativeConversationContext(environment: NodeJS.ProcessEnv, executorOnly = false):
  Promise<NativeConversationContext> {
  try {
    if (executorOnly) return contextSchema.parse({
      pipePath: environment.CODEX_APP_TOOLS_PIPE_PATH,
      callerThreadId: environment.CODEX_THREAD_ID,
      ...(environment.CODEX_APP_TOOLS_CALLER_HOST_ID === undefined ? {} :
        { callerHostId: environment.CODEX_APP_TOOLS_CALLER_HOST_ID }),
    });
    const path = nativeConversationContextPath(environment);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) throw new Error("Invalid pairing file");
    const text = await readFile(path, "utf8");
    if (Buffer.byteLength(text, "utf8") > 4096) throw new Error("Invalid pairing file");
    const { schemaVersion: _version, ...context } = z.object({
      schemaVersion: z.literal(1), ...contextSchema.shape,
    }).strict().parse(JSON.parse(text));
    return context;
  } catch {
    throw new NativeConversationAccessError("unpaired",
      "Connect the intended native host from a local Codex executor using scripts/connect-codex-host.mjs.");
  }
}

/** Explicit local setup only. Runtime probes never repair or rewrite a pairing. */
export async function connectNativeConversationHost(environment: NodeJS.ProcessEnv = process.env): Promise<string> {
  const context = await nativeConversationContext(environment, true);
  const path = nativeConversationContextPath(environment);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temporary, JSON.stringify({ schemaVersion: 1, ...context }), { flag: "wx", mode: 0o600 });
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
  return path;
}

export async function installedAppToolsServer(environment: NodeJS.ProcessEnv): Promise<string> {
  const root = join(environment.CODEX_HOME ?? join(environment.USERPROFILE ?? homedir(), ".codex"),
    "plugins", "cache", "openai-bundled", "codex-app-tools");
  try {
    const actualRoot = await realpath(root);
    const versions = (await readdir(root, { withFileTypes: true }))
      .filter(entry => entry.isDirectory() && /^[a-z0-9._-]{1,96}$/iu.test(entry.name))
      .map(entry => entry.name).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const version of versions) {
      const candidate = join(root, version, "server.mjs");
      try {
        const stat = await lstat(candidate);
        const actual = await realpath(candidate);
        if (stat.isFile() && !stat.isSymbolicLink() &&
            actual.toLowerCase().startsWith((actualRoot + sep).toLowerCase())) return actual;
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
  } catch { /* Use a safe, bounded failure instead of exposing local metadata. */ }
  throw new NativeConversationAccessError("unknown", "The installed first-party app-tools adapter is unavailable.");
}

/**
 * A missing pipe alone is not proof that the desktop app is stopped.
 * Inspect the installed package manifest and executable paths, without command
 * lines, chat data, tokens, launching the app or modifying its pairing.
 */
const WINDOWS_PRESENCE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "try {",
  "  $packages = @(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction Stop)",
  "  if ($packages.Count -ne 1) { 'unknown'; exit }",
  "  $package = $packages[0]",
  "  $root = [IO.Path]::GetFullPath($package.InstallLocation).TrimEnd('\\') + '\\'",
  "  $manifest = Get-AppxPackageManifest -Package $package.PackageFullName -ErrorAction Stop",
  "  $relative = @($manifest.Package.Applications.Application | ForEach-Object { [string]$_.Executable })",
  "  if ($relative.Count -eq 0) { 'unknown'; exit }",
  "  $paths = @()",
  "  foreach ($item in $relative) {",
  "    if ([string]::IsNullOrWhiteSpace($item) -or [IO.Path]::IsPathRooted($item)) { 'unknown'; exit }",
  "    $path = [IO.Path]::GetFullPath([IO.Path]::Combine($root, $item))",
  "    if (-not $path.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { 'unknown'; exit }",
  "    $paths += $path",
  "  }",
  "  $names = @($paths | ForEach-Object { [IO.Path]::GetFileName($_) })",
  "  $processes = @(Get-CimInstance Win32_Process -Property Name,ExecutablePath -ErrorAction Stop |",
  "    Where-Object { $names -contains $_.Name })",
  "  foreach ($process in $processes) {",
  "    if ([string]::IsNullOrWhiteSpace($process.ExecutablePath)) { 'unknown'; exit }",
  "    if ($paths -contains [IO.Path]::GetFullPath($process.ExecutablePath)) { 'running'; exit }",
  "  }",
  "  if ($processes.Count -gt 0) { 'unknown' } else { 'not-running' }",
  "} catch { 'unknown' }",
].join("\n");

async function installedDesktopPresence(): Promise<"running" | "not-running" | "unknown"> {
  if (process.platform !== "win32") return "unknown";
  return await new Promise(resolve => {
    execFile("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_PRESENCE_SCRIPT],
      { windowsHide: true, timeout: 5000, maxBuffer: 8192, encoding: "utf8" },
      (error, stdout) => {
        const state = stdout.trim();
        resolve(error === null && (state === "running" || state === "not-running") ? state : "unknown");
      });
  });
}

export async function nativeConversationAvailability(environment: NodeJS.ProcessEnv, executorOnly = false):
  Promise<NativeConversationAvailability> {
  let context: NativeConversationContext;
  try { context = await nativeConversationContext(environment, executorOnly); }
  catch (error) { return error instanceof NativeConversationAccessError ? error.availability : "unknown"; }
  if (process.platform !== "win32") return "unknown";
  try { await access(context.pipePath); return "ready"; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") return "unknown"; }
  try {
    const pipes = await readdir("\\\\.\\pipe\\");
    // A new/stale/ambiguous host must be explicitly paired; never guess its identity.
    if (pipes.some(name => /^codex-app-tools-[0-9a-f-]{36}$/iu.test(name))) return "unknown";
  } catch { return "unknown"; }
  return await installedDesktopPresence() === "not-running" ? "not-running" : "unknown";
}
