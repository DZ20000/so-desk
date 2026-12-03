import test from "node:test";
import assert from "node:assert/strict";
import { windowsPowerShellEnvironment } from "../src/windows-powershell-environment.mjs";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { captureProcessIdentity, captureProcessTree, stopExactProcessTree } from "../src/upgrade-windows-process.mjs";

const windows = { skip: process.platform !== "win32", timeout: 120_000 };
const hash = value => createHash("sha256").update(value).digest("hex");
const quote = value => "'" + value.replaceAll("'", "''") + "'";
function powershell(source) {
  const bootstrap = "[Console]::InputEncoding=[Text.UTF8Encoding]::new($false);[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);Invoke-Expression ([Console]::In.ReadToEnd())";
  const result = spawnSync(join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(bootstrap, "utf16le").toString("base64")],
    { input: "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';\n" + source,
      env: windowsPowerShellEnvironment(), encoding: "utf8", windowsHide: true, timeout: 30_000, maxBuffer: 32768 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return JSON.parse(result.stdout);
}
async function waitJson(path) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try { return JSON.parse(await readFile(path, "utf8")); }
    catch (error) { if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error; }
    await delay(25);
  }
  assert.fail("The isolated Job fixture did not become ready.");
}
function same(a, b) {
  return a !== null && a.pid === b.pid && a.createdAt === b.createdAt && a.sessionId === b.sessionId &&
    a.parentProcessId === b.parentProcessId && resolve(a.executable).toLowerCase() === resolve(b.executable).toLowerCase();
}
async function stopIfOwned(expected) {
  const current = await captureProcessIdentity(expected.pid);
  if (same(current, expected)) await stopExactProcessTree({ root: expected });
}

test("a real KILL_ON_JOB_CLOSE cascade still produces complete descendant-before-root exit proof", windows, async () => {
  const directory = await mkdtemp(join(tmpdir(), "scr-upgrade-job-")), runner = join(directory, "runner");
  const payload = join(directory, "payload.mjs"), config = join(directory, "fixture.json");
  const payloadReady = join(directory, "payload-ready.json"), parentReady = join(directory, "parent-ready.json");
  const parentFile = join(directory, "parent.mjs"), preparedFile = join(directory, "prepared.json");
  const payloadText = 'import{spawn}from"node:child_process";import{writeFileSync}from"node:fs";const children=[];for(let i=0;i<12;i++)children.push(spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore",windowsHide:true}).pid);writeFileSync(process.argv[2],JSON.stringify({pid:process.pid,children}));setInterval(()=>{},1000);';
  const parentText = 'import{spawn}from"node:child_process";import{readFileSync,writeFileSync}from"node:fs";const c=JSON.parse(readFileSync(process.argv[2],"utf8"));const launcher=spawn(c.LauncherPath,[c.ConfigurationPath,c.ConfigurationSha256],{stdio:"ignore",windowsHide:true});writeFileSync(process.argv[3],JSON.stringify({pid:process.pid,launcherPid:launcher.pid}));setInterval(()=>{},1000);';
  let parent = null, exited = null, tree = null, launcher = null;
  try {
    await mkdir(runner); await writeFile(payload, payloadText); await writeFile(config, '{"isolated":true}');
    await writeFile(parentFile, parentText);
    const files = [[process.execPath, hash(await readFile(process.execPath))], [payload, hash(payloadText)], [config, hash('{"isolated":true}')]];
    const pins = "@{" + files.map(([path, sha]) => quote(path) + "=" + quote(sha)).join(";") + "}";
    const helper = fileURLToPath(new URL("../src/maintenance-task-action.ps1", import.meta.url));
    const prepared = powershell(". " + quote(helper) + "\n$p=New-MaintenanceTaskAction -TaskName 'SovereignJobCascadeFixture' -StorageRoot " +
      quote(runner) + " -Executable " + quote(process.execPath) + " -Arguments " + quote('"' + payload + '" "' + payloadReady + '"') +
      " -WorkingDirectory " + quote(directory) + " -LogPath " + quote(join(directory, "launcher.log")) + " -PinnedFiles " + pins +
      "\n$p|Select-Object LauncherPath,LauncherSha256,ConfigurationPath,ConfigurationSha256|ConvertTo-Json -Compress");
    await writeFile(preparedFile, JSON.stringify(prepared));
    parent = spawn(process.execPath, [parentFile, preparedFile, parentReady], { stdio: "ignore", windowsHide: true });
    exited = once(parent, "exit");
    const parentReceipt = await waitJson(parentReady), childReceipt = await waitJson(payloadReady);
    assert.equal(parentReceipt.pid, parent.pid); assert.equal(childReceipt.children.length, 12);
    tree = await captureProcessTree(await captureProcessIdentity(parent.pid));
    launcher = tree.knownDescendants.find(value => value.pid === parentReceipt.launcherPid);
    assert.ok(launcher);
    const ordered = { ...tree, knownDescendants: [launcher, ...tree.knownDescendants.filter(value => value.pid !== launcher.pid)] };
    // Killing this real launcher closes its native Job and concurrently terminates
    // its payload and descendants, independently of the later explicit requests.
    const result = await stopExactProcessTree(ordered);
    assert.equal(result.allRequestedExited, true);
    assert.equal(result.stopOrder, "descendants-before-root");
    assert.equal(result.processes.at(-1).identity.pid, tree.root.pid);
    assert.deepEqual(new Set(result.processes.map(value => value.identity.pid)),
      new Set([tree.root.pid, ...tree.knownDescendants.map(value => value.pid)]));
    assert.ok(result.processes.every(value => value.observation === "owned-handle-signaled"));
    await exited;
  } finally {
    if (launcher) await stopIfOwned(launcher);
    if (parent && parent.exitCode === null && parent.signalCode === null) parent.kill();
    if (exited) await exited;
    if (tree) for (const value of tree.knownDescendants) {
      let exists = false; try { process.kill(value.pid, 0); exists = true; } catch {}
      if (exists) await stopIfOwned(value);
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a real access-denied request is rejected while alive and accepted only after the same handle signals exit", windows, async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore", windowsHide: true });
  const exited = once(child, "exit");
  try {
    const identity = await captureProcessIdentity(child.pid);
    const module = await readFile(new URL("../src/upgrade-windows-process.mjs", import.meta.url), "utf8");
    const marker = "const NATIVE_SOURCE = String.raw" + String.fromCharCode(96);
    const start = module.indexOf(marker), end = module.indexOf(String.fromCharCode(96) + ";", start + marker.length);
    assert.ok(start >= 0 && end > start);
    const nativeSource = module.slice(start + marker.length, end);
    const result = powershell("Add-Type -TypeDefinition @'\n" + nativeSource + "\n'@\n" + String.raw`
Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;
public static class RestrictedProcessFixture {
 [DllImport("kernel32.dll",SetLastError=true)] public static extern IntPtr OpenProcess(uint access,bool inherit,int pid);
 [DllImport("kernel32.dll",SetLastError=true)] public static extern bool CloseHandle(IntPtr handle);
}
'@
$p=$null;$restricted=[IntPtr]::Zero
try {
 $p=[Diagnostics.Process]::GetProcessById(CHILD_PID);$strong=$p.Handle
 if([UpgradeProcessNative]::Born($strong) -cne CHILD_BIRTH){throw 'FIXTURE_IDENTITY_CHANGED'}
 $restricted=[RestrictedProcessFixture]::OpenProcess(0x00101000,$false,$p.Id)
 if($restricted -eq [IntPtr]::Zero){throw 'FIXTURE_HANDLE_UNAVAILABLE'}
 $denied=[UpgradeProcessNative]::RequestStop($restricted)
 if($denied -ne 5){throw 'EXPECTED_ACCESS_DENIAL'}
 $rejected=$false
 try{[UpgradeProcessNative]::ConfirmStop($restricted,50,$denied)}
 catch{$cause=$_.Exception;while($null -ne $cause.InnerException){$cause=$cause.InnerException};if($cause.NativeErrorCode -ne 5){throw};$rejected=$true}
 if(-not $rejected -or [UpgradeProcessNative]::Wait($restricted,0)){throw 'LIVE_PROCESS_WAS_NOT_REJECTED'}
 $accepted=[UpgradeProcessNative]::RequestStop($strong)
 [UpgradeProcessNative]::ConfirmStop($strong,5000,$accepted)
 $afterExit=[UpgradeProcessNative]::RequestStop($restricted)
 if($afterExit -ne 5){throw 'EXPECTED_EXITED_HANDLE_DENIAL'}
 [UpgradeProcessNative]::ConfirmStop($restricted,5000,$afterExit)
 [pscustomobject]@{liveDenied=$true;liveStillRunningAfterDenial=$true;sameHandleExitObserved=$true;deniedErrorCode=$denied;afterExitErrorCode=$afterExit}|ConvertTo-Json -Compress
}finally{if($restricted -ne [IntPtr]::Zero){[void][RestrictedProcessFixture]::CloseHandle($restricted)};if($null -ne $p){$p.Dispose()}}
`
      .replace("CHILD_PID", () => String(identity.pid)).replace("CHILD_BIRTH", () => quote(identity.createdAt)));
    assert.equal(result.liveDenied, true); assert.equal(result.liveStillRunningAfterDenial, true);
    assert.equal(result.sameHandleExitObserved, true); assert.equal(result.deniedErrorCode, 5);
    assert.equal(result.afterExitErrorCode, 5);
    await exited;
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  }
});
