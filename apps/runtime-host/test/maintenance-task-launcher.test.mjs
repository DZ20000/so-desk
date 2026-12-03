import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { closeMaintenanceHostTask, maintenanceTaskStatus } from "../src/upgrade-scheduler.mjs";
import { captureProcessIdentity } from "../src/upgrade-windows-process.mjs";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { windowsPowerShellEnvironment } from "../src/windows-powershell-environment.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const quote = value => "'" + value.replaceAll("'", "''") + "'";
const exists = path => access(path).then(() => true, () => false);
function powershell(source, timeout = 120_000) {
  const executable = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const result = spawnSync(executable, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(source, "utf16le").toString("base64")],
    { env: windowsPowerShellEnvironment(), encoding: "utf8", windowsHide: true, shell: false, timeout, maxBuffer: 32768 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return JSON.parse(result.stdout);
}
async function exitWithin(promise) {
  let timeout;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error("The fixture launcher did not exit within 10 seconds.")), 10_000);
    })]);
  } finally { clearTimeout(timeout); }
}

const OWNED_JOB_PROOF = String.raw`$ErrorActionPreference='Stop'
. ACTION_HELPER
$prepared=New-MaintenanceTaskAction -TaskName 'SovereignMaintenanceJobAudit' -StorageRoot RUNNER -Executable NODE -Arguments ARGUMENTS -WorkingDirectory ROOT -LogPath LOGFILE -PinnedFiles PINS
$proof=@()
foreach($mode in @('forced-launcher-exit','ordinary-child-exit')) {
  $launcher=$null;$child=$null;$descendant=$null
  try {
    Remove-Item -LiteralPath STARTED,RELEASE -Force -ErrorAction SilentlyContinue
    $before=[DateTime]::UtcNow
    $info=[Diagnostics.ProcessStartInfo]::new($prepared.LauncherPath,('"'+$prepared.ConfigurationPath+'" '+$prepared.ConfigurationSha256))
    $info.UseShellExecute=$false;$info.CreateNoWindow=$true
    $launcher=[Diagnostics.Process]::Start($info);$launcherHandle=$launcher.Handle
    $until=[DateTime]::UtcNow.AddSeconds(10)
    while(-not (Test-Path -LiteralPath STARTED)) {
      if($launcher.HasExited -or [DateTime]::UtcNow -gt $until){throw 'Owned job fixture did not start.'}
      Start-Sleep -Milliseconds 25
    }
    $p=[IO.File]::ReadAllText(STARTED)|ConvertFrom-Json
    $child=[Diagnostics.Process]::GetProcessById($p.pid);$childHandle=$child.Handle
    $descendant=[Diagnostics.Process]::GetProcessById($p.descendantPid);$descendantHandle=$descendant.Handle
    foreach($owned in @($child,$descendant)) {
      if($owned.StartTime.ToUniversalTime() -lt $before -or -not $owned.MainModule.FileName.Equals(NODE,[StringComparison]::OrdinalIgnoreCase)){throw 'Fixture process identity changed.'}
    }
    if($mode -eq 'forced-launcher-exit'){$launcher.Kill()}else{[IO.File]::WriteAllText(RELEASE,'finish')}
    $launcherExited=$launcher.WaitForExit(10000)
    $childExited=$child.WaitForExit(5000);$descendantExited=$descendant.WaitForExit(5000)
    $proof+=,[pscustomobject]@{mode=$mode;launcherPid=$launcher.Id;childPid=$child.Id;descendantPid=$descendant.Id;launcherExited=$launcherExited;childExited=$childExited;descendantExited=$descendantExited;heldIdentityHandles=$true}
    if(-not ($launcherExited -and $childExited -and $descendantExited)){throw 'An owned process survived its launcher.'}
  } finally {
    foreach($owned in @($launcher,$child,$descendant)) {
      if($null -ne $owned){try{if(-not $owned.HasExited){$owned.Kill();[void]$owned.WaitForExit(5000)}}finally{$owned.Dispose()}}
    }
  }
}
[pscustomobject]@{checks=$proof;launcherSha256=$prepared.LauncherSha256;configurationSha256=$prepared.ConfigurationSha256}|ConvertTo-Json -Depth 5 -Compress`;

test("maintenance launcher pins its inputs and owns its ordinary child process tree",
  { skip: process.platform !== "win32", timeout: 360_000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), "sovereign-maintenance-launcher-"));
    const runner = join(root, "runner");
    const started = join(root, "payload-started.json"), release = join(root, "payload-release");
    const payload = join(root, "harmless-payload.mjs"), config = join(root, "fixture-config.json");
    const payloadText = 'import {writeFileSync,existsSync} from "node:fs";writeFileSync(process.argv[2],JSON.stringify({pid:process.pid}));const end=Date.now()+20000;const timer=setInterval(()=>{if(existsSync(process.argv[3])||Date.now()>end){clearInterval(timer);process.exit(0)}},50);';
    const configText = '{"fixture":"unchanged"}';
    let activeGui = null, activeExit = null;
    function runLauncher(prepared) {
      const gui = spawn(prepared.LauncherPath, [prepared.ConfigurationPath, prepared.ConfigurationSha256],
        { windowsHide: true, stdio: "ignore", shell: false });
      activeGui = gui;
      activeExit = new Promise((resolve, reject) => {
        gui.once("error", reject);
        gui.once("exit", (code, signal) => resolve({ code, signal }));
      });
      return { gui, exit: activeExit };
    }
    try {
      await mkdir(runner);
      for (const name of ["maintenance-task-action.ps1", "maintenance-task-launcher.cs"]) {
        await writeFile(join(runner, name), await readFile(new URL("../src/" + name, import.meta.url)));
      }
      await writeFile(payload, payloadText); await writeFile(config, configText);
      const files = [[process.execPath, hash(await readFile(process.execPath))], [payload, hash(payloadText)], [config, hash(configText)]];
      const pins = "@{" + files.map(([path, sha]) => quote(path) + "=" + quote(sha)).join(";") + "}";
      const argumentsText = '"' + payload + '" "' + started + '" "' + release + '"';
      const prepared = powershell([
        "$ErrorActionPreference='Stop'", ". " + quote(join(runner, "maintenance-task-action.ps1")),
        "$prepared=New-MaintenanceTaskAction -TaskName 'SovereignMaintenanceTest' -StorageRoot " + quote(runner) +
          " -Executable " + quote(process.execPath) + " -Arguments " + quote(argumentsText) + " -WorkingDirectory " + quote(root) +
          " -LogPath " + quote(join(root, "launcher.log")) + " -PinnedFiles " + pins,
        "$prepared | Select-Object LauncherPath,LauncherSha256,ConfigurationPath,ConfigurationSha256 | ConvertTo-Json -Compress",
      ].join("\n"));
      assert.equal(hash(await readFile(prepared.LauncherPath)), prepared.LauncherSha256);
      const xml = await readFile(prepared.ConfigurationPath, "utf8");
      assert.equal(hash(xml), prepared.ConfigurationSha256);
      await t.test("XML drift fails before the configured payload starts", async () => {
        await writeFile(prepared.ConfigurationPath, xml.replace(/<Arguments>[\s\S]*?<\/Arguments>/, "<Arguments>changed-invalid-arguments</Arguments>"));
        try {
          const result = await exitWithin(runLauncher(prepared).exit);
          assert.equal(result.code, 1); assert.equal(await exists(started), false);
        } finally { await writeFile(prepared.ConfigurationPath, xml); }
      });
      await t.test("payload byte drift fails before the configured payload starts", async () => {
        await writeFile(payload, payloadText + "\n// changed after preparation");
        try {
          const result = await exitWithin(runLauncher(prepared).exit);
          assert.equal(result.code, 1); assert.equal(await exists(started), false);
        } finally { await writeFile(payload, payloadText); }
      });
      const valid = runLauncher(prepared);
      const deadline = Date.now() + 10_000;
      while (!await exists(started) && Date.now() < deadline) {
        if (valid.gui.exitCode !== null) break;
        await delay(25);
      }
      assert.equal(await exists(started), true, "The valid harmless payload did not start.");
      for (const [path, bytes, label] of [[config, configText, "configuration"], [payload, payloadText, "payload"]]) {
        await t.test("live " + label + " input denies writes and preserves bytes", async () => {
          await assert.rejects(() => writeFile(path, "unexpected write"));
          assert.equal(hash(await readFile(path)), hash(bytes));
        });
      }
      await writeFile(release, "finish");
      const validExit = await exitWithin(valid.exit);
      assert.equal(validExit.code, 0);
      await t.test("input handles release after the child exits", async () => {
        await writeFile(config, "after child exit");
        assert.equal(await readFile(config, "utf8"), "after child exit");
      });
      await writeFile(config, configText);
      const jobPayload = join(root, "harmless-job-payload.mjs");
      const jobStarted = join(root, "job-payload-started.json"), jobRelease = join(root, "job-payload-release");
      const jobText = 'import {spawn} from "node:child_process";import {writeFileSync,existsSync} from "node:fs";const child=spawn(process.execPath,["-e","setTimeout(()=>process.exit(0),30000)"],{stdio:"ignore",windowsHide:true});writeFileSync(process.argv[2],JSON.stringify({pid:process.pid,descendantPid:child.pid}));const end=Date.now()+30000;const timer=setInterval(()=>{if(existsSync(process.argv[3])||Date.now()>end){clearInterval(timer);process.exit(0)}},30);';
      await writeFile(jobPayload, jobText);
      const jobPins = "@{" + [[process.execPath, hash(await readFile(process.execPath))], [jobPayload, hash(jobText)], [config, hash(configText)]]
        .map(([path, sha]) => quote(path) + "=" + quote(sha)).join(";") + "}";
      const replacements = {
        ACTION_HELPER: quote(join(runner, "maintenance-task-action.ps1")), RUNNER: quote(runner), NODE: quote(process.execPath),
        ARGUMENTS: quote('"' + jobPayload + '" "' + jobStarted + '" "' + jobRelease + '"'), ROOT: quote(root),
        LOGFILE: quote(join(root, "job-launcher.log")), PINS: jobPins, STARTED: quote(jobStarted), RELEASE: quote(jobRelease),
      };
      // No scheduled task is registered. The real GUI launcher and its real Node
      // descendants are checked through held process handles, then cleaned up.
      const proof = powershell(OWNED_JOB_PROOF.replace(/\b(ACTION_HELPER|RUNNER|NODE|ARGUMENTS|ROOT|LOGFILE|PINS|STARTED|RELEASE)\b/g,
        key => replacements[key]), 60_000);
      for (const result of proof.checks) {
        await t.test(result.mode + " reaps the actual child and grandchild", () => {
          assert.equal(result.heldIdentityHandles, true);
          assert.equal(result.launcherExited, true); assert.equal(result.childExited, true); assert.equal(result.descendantExited, true);
        });
      }
    } finally {
      if (activeGui && activeGui.exitCode === null && activeGui.signalCode === null) {
        await writeFile(release, "cleanup").catch(() => {});
        await exitWithin(activeExit).catch(async () => { activeGui.kill(); await exitWithin(activeExit); });
      }
      await rm(root, { recursive: true, force: true });
    }
  });


async function schedulerCloseFixture(role, payloadText) {
  const root = await mkdtemp(join(tmpdir(), "scr-task-close-"));
  const runner = join(root, "runner"), payload = join(root, "payload.cjs"), config = join(root, "fixture.json");
  const taskName = "SovereignMaintenance" + (role === "host" ? "Host-" : "Worker-") + randomUUID();
  const configText = JSON.stringify({ isolated: true, taskName, role });
  await mkdir(runner); await writeFile(payload, payloadText); await writeFile(config, configText);
  const pins = "@{" + [[process.execPath, hash(await readFile(process.execPath))], [payload, hash(payloadText)], [config, hash(configText)]]
    .map(([path, sha]) => quote(path) + "=" + quote(sha)).join(";") + "}";
  const helper = fileURLToPath(new URL("../src/maintenance-task-action.ps1", import.meta.url));
  let receipt;
  try { receipt = powershell([
    "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$created=$false",
    "$name=" + quote(taskName), "$taskPath='\\'",
    "try {",
    "$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    "if(Get-ScheduledTask -TaskName $name -TaskPath $taskPath -ErrorAction SilentlyContinue){throw 'FIXTURE_TASK_EXISTS'}",
    ". " + quote(helper),
    "$prepared=New-MaintenanceTaskAction -TaskName $name -StorageRoot " + quote(runner) +
      " -Executable " + quote(process.execPath) + " -Arguments " + quote('"' + payload + '" "' + root + '"') +
      " -WorkingDirectory " + quote(root) + " -LogPath " + quote(join(root, "launcher.log")) + " -PinnedFiles " + pins,
    "$at=(Get-Date).AddSeconds(40)",
    "$trigger=New-ScheduledTaskTrigger -Once -At $at -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Minutes 2)",
    "$principal=New-ScheduledTaskPrincipal -UserId $sid -LogonType Interactive -RunLevel Limited",
    "$settings=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 2)",
    "Register-ScheduledTask -TaskName $name -TaskPath $taskPath -Action $prepared.Action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null",
    "$created=$true",
    "$xml=Export-ScheduledTask -TaskName $name -TaskPath $taskPath",
    "$hash=[Security.Cryptography.SHA256]::Create()",
    "try{$digest=([BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($xml)))).Replace('-','').ToLowerInvariant()}finally{$hash.Dispose()}",
    "[pscustomobject]@{schemaVersion='scr.maintenance-task-receipt/v1';role=" + quote(role) +
      ";taskName=$name;taskPath=$taskPath;ownerId=$sid;xmlSha256=$digest;launcherPath=$prepared.LauncherPath;triggerAt=$at.ToUniversalTime().ToString('o')}|ConvertTo-Json -Compress",
    "}catch{if($created){Unregister-ScheduledTask -TaskName $name -TaskPath $taskPath -Confirm:$false};throw}",
  ].join("\n")); } catch (error) { await rm(root, { recursive: true, force: true }); throw error; }
  await writeFile(join(root, "receipt.json"), JSON.stringify(receipt));
  return { root, receipt };
}
function startCloseFixture(receipt) {
  powershell("$ErrorActionPreference='Stop';Start-ScheduledTask -TaskName " + quote(receipt.taskName) +
    " -TaskPath '\\';@{started=$true}|ConvertTo-Json -Compress");
}
async function closeFixtureCleanup(fixture, originalError = null) {
  if (!fixture) return;
  try {
    const result = powershell([
      "$ErrorActionPreference='Stop';$name=" + quote(fixture.receipt.taskName),
      "$task=Get-ScheduledTask -TaskName $name -TaskPath '\\' -ErrorAction SilentlyContinue",
      "if($task){$observedOwner=[string]$task.Principal.UserId;$observedLauncher=[string]$task.Actions.Execute",
      "if($observedOwner -ne " + quote(fixture.receipt.ownerId) +
        " -or $observedLauncher -ne " + quote(fixture.receipt.launcherPath) + "){",
      // Self-unregister can invalidate a CIM object's lazy properties. Absence is
      // safe cleanup; a still-registered task with different identity is untouched.
      "if(Get-ScheduledTask -TaskName $name -TaskPath '\\' -ErrorAction SilentlyContinue){throw ('FIXTURE_TASK_CHANGED owner='+$observedOwner+' launcher='+$observedLauncher)}",
      "$task=$null}}",
      "if($task){try{",
      "Disable-ScheduledTask -TaskName $name -TaskPath '\\'|Out-Null",
      "Stop-ScheduledTask -TaskName $name -TaskPath '\\'",
      "Unregister-ScheduledTask -TaskName $name -TaskPath '\\' -Confirm:$false",
      "}catch{if(Get-ScheduledTask -TaskName $name -TaskPath '\\' -ErrorAction SilentlyContinue){throw}}}",
      "@{absent=($null -eq (Get-ScheduledTask -TaskName $name -TaskPath '\\' -ErrorAction SilentlyContinue))}|ConvertTo-Json -Compress",
    ].join("\n"));
    assert.equal(result.absent, true);
    await rm(fixture.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (cleanupError) {
    if (originalError) throw new AggregateError([originalError, cleanupError], "The fixture failed and its exact-task cleanup also failed.");
    throw cleanupError;
  }
}
async function waitCloseFixtureJson(path, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { return JSON.parse(await readFile(path, "utf8")); }
    catch (error) { if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error; }
    await delay(25);
  }
  assert.fail("The isolated scheduled payload did not publish its receipt.");
}
async function assertOriginalProcessesExited(identities) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const live = await Promise.all(identities.map(async expected => {
      const current = await captureProcessIdentity(expected.pid);
      return current !== null && current.createdAt === expected.createdAt;
    }));
    if (live.every(value => !value)) return;
    await delay(100);
  }
  assert.fail("An original isolated scheduled process survived closure.");
}

test("closing a host disarms its scheduled repeat and preserves the original process evidence",
  { skip: process.platform !== "win32", timeout: 480_000 }, async t => {
    let fixture = null, failure = null;
    const payload = 'const{spawn}=require("node:child_process");const fs=require("node:fs"),p=require("node:path"),root=process.argv[2];const child=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore",windowsHide:true});fs.appendFileSync(p.join(root,"starts.log"),process.pid+"\\n");fs.writeFileSync(p.join(root,"ready.json"),JSON.stringify({pid:process.pid,childPid:child.pid}));setInterval(()=>{},1000);';
    try {
      fixture = await schedulerCloseFixture("host", payload);
      startCloseFixture(fixture.receipt);
      const readyPath = join(fixture.root, "ready.json");
      const ready = await waitCloseFixtureJson(readyPath), originalReady = await readFile(readyPath);
      const host = await captureProcessIdentity(ready.pid), child = await captureProcessIdentity(ready.childPid);
      assert.ok(host); assert.ok(child);
      const launcher = await captureProcessIdentity(host.parentProcessId);
      assert.ok(launcher);
      await t.test("a changed XML pin cannot close the running task", () => {
        assert.throws(() => closeMaintenanceHostTask({ ...fixture.receipt, xmlSha256: "f".repeat(64) }),
          { code: "SCHEDULED_TASK_OPERATION_FAILED" });
        assert.equal(maintenanceTaskStatus(fixture.receipt).state, "Running");
      });
      await t.test("a different SID cannot close the running task", () => {
        assert.throws(() => closeMaintenanceHostTask({ ...fixture.receipt, ownerId: "S-1-5-21-0-0-0-1001" }),
          { code: "SCHEDULED_TASK_OPERATION_FAILED" });
        assert.equal(maintenanceTaskStatus(fixture.receipt).state, "Running");
      });
      assert.ok(Date.now() + 3000 < Date.parse(fixture.receipt.triggerAt), "The repeat boundary must still be ahead of closure.");
      const result = closeMaintenanceHostTask(fixture.receipt);
      assert.equal(result.verified, true);
      assert.equal(maintenanceTaskStatus(fixture.receipt).absent, true);
      await assertOriginalProcessesExited([launcher, host, child]);
      // Pass the real timer boundary: a stopped-but-registered task would launch again.
      await delay(Math.max(0, Date.parse(fixture.receipt.triggerAt) + 2000 - Date.now()));
      assert.deepEqual(await readFile(readyPath), originalReady);
      assert.equal((await readFile(join(fixture.root, "starts.log"), "utf8")).trim().split("\n").length, 1);
      assert.equal(maintenanceTaskStatus(fixture.receipt).absent, true);
      t.diagnostic("Real host, child and launcher exited; the scheduled boundary passed without a replacement ready receipt.");
    } catch (error) { failure = error; throw error; }
    finally { await closeFixtureCleanup(fixture, failure); }
  });

test("a worker only unregisters itself and can finish its own receipt",
  { skip: process.platform !== "win32", timeout: 240_000 }, async t => {
    let fixture = null, failure = null;
    const schedulerUrl = pathToFileURL(fileURLToPath(new URL("../src/upgrade-scheduler.mjs", import.meta.url))).href;
    const payload = 'const fs=require("node:fs"),p=require("node:path"),root=process.argv[2];import(' + JSON.stringify(schedulerUrl) + ').then(({removeMaintenanceTask})=>{const receipt=JSON.parse(fs.readFileSync(p.join(root,"receipt.json"),"utf8"));removeMaintenanceTask(receipt);fs.writeFileSync(p.join(root,"finished.json"),JSON.stringify({pid:process.pid,continuedAfterUnregister:true}));}).catch(error=>{process.stderr.write(String(error.code||error)+"\\n");process.exitCode=1;});';
    try {
      fixture = await schedulerCloseFixture("worker", payload);
      assert.throws(() => closeMaintenanceHostTask(fixture.receipt), { code: "INVALID_TASK_ROLE" });
      await assert.rejects(() => closeFixtureCleanup({ ...fixture, receipt: { ...fixture.receipt, launcherPath: join(fixture.root, "wrong-launcher.exe") } }), /FIXTURE_TASK_CHANGED/);
      assert.notEqual(maintenanceTaskStatus(fixture.receipt).absent, true, "A changed cleanup identity must not delete the fixture task.");
      startCloseFixture(fixture.receipt);
      // The private scheduler call may take its full 45-second deadline. Do not
      // start cleanup against that still-running call after only 15 seconds.
      const finished = await waitCloseFixtureJson(join(fixture.root, "finished.json"), 60_000);
      assert.equal(finished.continuedAfterUnregister, true);
      assert.equal(maintenanceTaskStatus(fixture.receipt).absent, true);
      const deadline = Date.now() + 10_000;
      let log = "";
      while (Date.now() < deadline) {
        log = await readFile(join(fixture.root, "launcher.log"), "utf8");
        if (log.includes("exitCode=0")) break;
        await delay(50);
      }
      assert.ok(log.includes("exitCode=0"), log);
    } catch (error) {
      failure = error;
      if (fixture) t.diagnostic("Owned fixture launcher evidence: " + await readFile(join(fixture.root, "launcher.log"), "utf8").then(value => value.slice(-4096), () => "not published"));
      throw error;
    } finally { await closeFixtureCleanup(fixture, failure); }
  });
