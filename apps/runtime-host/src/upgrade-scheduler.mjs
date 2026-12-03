// Current-user, fixed-transaction scheduler adapter. Nothing here is an MCP tool.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { join, sep } from "node:path";
import { imageFile, plainImageDirectory, requireImage } from "./upgrade-image.mjs";
import { windowsPowerShellEnvironment } from "./windows-powershell-environment.mjs";

const validatedPlans = new WeakMap();
const TASK_PATH = "\\";
const HASH = /^[a-f0-9]{64}$/u;
const HELPERS = Object.freeze({
  "maintenance-task-action.ps1": "4683ac50dcdb6df35a917300a53f915e32e46d4ee178ae0f69074edae94fb2af",
  "maintenance-task-launcher.cs": "32651aa476448e318a1a2e0804bb44ab76c3fba5bf650209b4f6c0eadc2add75",
});
const q = value => { requireImage(typeof value === "string" && !/[\0\r\n]/u.test(value), "INVALID_SCHEDULER_VALUE"); return "'" + value.replaceAll("'", "''") + "'"; };
function powershell(script) {
  requireImage(process.platform === "win32", "WINDOWS_REQUIRED");
  const command = "$ErrorActionPreference='Stop'\n" + script;
  const r = spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")],
    { env: windowsPowerShellEnvironment(), encoding: "utf8", windowsHide: true, shell: false, timeout: 45_000, maxBuffer: 16384 });
  requireImage(r.status === 0 && !r.error, "SCHEDULED_TASK_OPERATION_FAILED");
  let value; try { value = JSON.parse(r.stdout); } catch { requireImage(false, "SCHEDULED_TASK_INVALID_RECEIPT"); }
  return value;
}
const principalSid = "function Get-TaskPrincipalSid($task) { $value=[string]$task.Principal.UserId; if($value -match '^S-1-(?:[0-9]+-)*[0-9]+$'){return $value}; return ([Security.Principal.NTAccount]::new($value)).Translate([Security.Principal.SecurityIdentifier]).Value }";
const xmlDigest = "$xml=Export-ScheduledTask -TaskName $name -TaskPath $taskPath\n$hash=[Security.Cryptography.SHA256]::Create()\ntry{$digest=([BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($xml)))).Replace('-','').ToLowerInvariant()}finally{$hash.Dispose()}";
export async function maintenanceTaskPlan(input, role) {
  requireImage(role === "host" || role === "worker", "INVALID_TASK_ROLE");
  requireImage(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(input.transactionId) &&
    /^S-1-(?:\d+-)*\d+$/u.test(input.ownerId) && ["configSha256", "workerPlanSha256", "nodeSha256", "hostBundleSha256", "workerBundleSha256"].every(key => HASH.test(input[key])), "INVALID_TASK_PLAN");
  await plainImageDirectory(input.stateDirectory);
  const runner = join(input.stateDirectory, "runner"); await plainImageDirectory(runner);
  const bundle = join(runner, role === "host" ? "upgrade-host.cjs" : "upgrade-worker.cjs"), executable = join(runner, "node.exe");
  for (const [path, expected] of [[executable, input.nodeSha256], [bundle, role === "host" ? input.hostBundleSha256 : input.workerBundleSha256],
    [join(input.stateDirectory, "config.json"), input.configSha256], ...Object.entries(HELPERS).map(([path, sha]) => [join(runner, path), sha])]) {
    requireImage((await imageFile(path))?.sha256 === expected, "SCHEDULED_TASK_PIN_MISMATCH");
  }
  if (role === "worker") requireImage((await imageFile(join(input.stateDirectory, "worker-plan.json")))?.sha256 === input.workerPlanSha256, "SCHEDULED_TASK_PIN_MISMATCH");
  // Windows argument quoting is unambiguous because locally canonical paths cannot contain a quote.
  requireImage(![bundle, input.stateDirectory, executable].some(path => path.includes('"')), "INVALID_TASK_PATH");
  const argumentLine = '"' + bundle + '" --state-directory "' + input.stateDirectory + '" --config-sha256 ' + input.configSha256 +
    (role === "worker" ? " --worker-plan-sha256 " + input.workerPlanSha256 + " --apply" : " --bundle-sha256 " + input.hostBundleSha256);
  const plan = { schemaVersion: "scr.maintenance-scheduled-task/v1", role, transactionId: input.transactionId,
    taskName: "SovereignMaintenance" + (role === "host" ? "Host-" : "Worker-") + input.transactionId,
    taskPath: TASK_PATH, ownerId: input.ownerId, stateDirectory: input.stateDirectory, runner, executable, bundle, argumentLine,
    nodeSha256: input.nodeSha256, bundleSha256: role === "host" ? input.hostBundleSha256 : input.workerBundleSha256, configSha256: input.configSha256,
    helper: join(runner, "maintenance-task-action.ps1"), logPath: join(input.stateDirectory, role + "-scheduler.log"),
    principal: Object.freeze({ logonType: "Interactive", runLevel: "Limited" }), recovery: Object.freeze({ repeatMinutes: 1, repeatHours: 24, multipleInstances: "IgnoreNew" }) };
  Object.freeze(plan); validatedPlans.set(plan, { ...input }); return plan;
}
export async function registerMaintenanceTask(plan) {
  const input = validatedPlans.get(plan);
  requireImage(input !== undefined, "UNVERIFIED_TASK_PLAN");
  const fresh = await maintenanceTaskPlan(input, plan.role);
  requireImage(JSON.stringify(fresh) === JSON.stringify(plan), "SCHEDULED_TASK_PLAN_CHANGED");
  const filePins = { [plan.executable]: input.nodeSha256, [plan.bundle]: plan.bundleSha256,
    [join(input.stateDirectory, "config.json")]: input.configSha256 };
  if (plan.role === "worker") filePins[join(input.stateDirectory, "worker-plan.json")] = input.workerPlanSha256;
  const pinsArgument = "@{" + Object.entries(filePins).map(([path, hash]) => q(path) + "=" + q(hash)).join(";") + "}";
  const script = [
    "$ProgressPreference='SilentlyContinue'", principalSid, "$created=$false", "try {",
    "$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    "if($sid -ne " + q(plan.ownerId) + "){throw 'OWNER_MISMATCH'}",
    "$name=" + q(plan.taskName), "$taskPath=" + q(TASK_PATH),
    "if(Get-ScheduledTask -TaskName $name -TaskPath $taskPath -ErrorAction SilentlyContinue){throw 'TASK_ALREADY_EXISTS'}",
    ". " + q(plan.helper),
    "$prepared=New-MaintenanceTaskAction -TaskName $name -StorageRoot " + q(plan.runner) + " -Executable " + q(plan.executable) +
      " -Arguments " + q(plan.argumentLine) + " -WorkingDirectory " + q(plan.stateDirectory) + " -LogPath " + q(plan.logPath) + " -PinnedFiles " + pinsArgument,
    "$action=$prepared.Action",
    "$trigger=New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(1)) -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Hours 24)",
    "$principal=New-ScheduledTaskPrincipal -UserId $sid -LogonType Interactive -RunLevel Limited",
    "$settings=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 24)",
    "Register-ScheduledTask -TaskName $name -TaskPath $taskPath -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null",
    "$created=$true",
    "$task=Get-ScheduledTask -TaskName $name -TaskPath $taskPath",
    "if($task.Principal.RunLevel -ne 'Limited' -or (Get-TaskPrincipalSid $task) -ne $sid){throw 'TASK_PRINCIPAL_MISMATCH'}",
    xmlDigest,
    "[pscustomobject]@{schemaVersion='scr.maintenance-task-receipt/v1';taskName=$name;taskPath=$taskPath;ownerId=$sid;xmlSha256=$digest;actionLauncherPath=$prepared.LauncherPath;actionLauncherSha256=$prepared.LauncherSha256;actionConfigurationPath=$prepared.ConfigurationPath;actionConfigurationSha256=$prepared.ConfigurationSha256;runLevel='Limited';logonType='Interactive';role=" + q(plan.role) + "}|ConvertTo-Json -Compress",
    "} catch { if($created){ Stop-ScheduledTask -TaskName $name -TaskPath $taskPath -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName $name -TaskPath $taskPath -Confirm:$false -ErrorAction SilentlyContinue }; throw }",
  ].join("\n");
  return { ...powershell(script), pins: Object.freeze({ ...input }) };
}
function ownedTask(receipt, action) {
  requireImage(["start", "stop", "remove", "close", "status"].includes(action) && receipt.schemaVersion === "scr.maintenance-task-receipt/v1" &&
    /^SovereignMaintenance(?:Host|Worker)-[a-f0-9-]{36}$/u.test(receipt.taskName) && receipt.taskPath === TASK_PATH &&
    /^S-1-(?:\d+-)*\d+$/u.test(receipt.ownerId) && HASH.test(receipt.xmlSha256), "INVALID_TASK_RECEIPT");
  requireImage(action !== "close" || (receipt.role === "host" && receipt.taskName.startsWith("SovereignMaintenanceHost-")), "INVALID_TASK_ROLE");
  const operation = action === "start" ? "Start-ScheduledTask -TaskName $name -TaskPath $taskPath" : action === "stop" ? "Stop-ScheduledTask -TaskName $name -TaskPath $taskPath"
    : action === "remove" ? "Unregister-ScheduledTask -TaskName $name -TaskPath $taskPath -Confirm:$false"
    : action === "close" ? "Disable-ScheduledTask -TaskName $name -TaskPath $taskPath | Out-Null\nStop-ScheduledTask -TaskName $name -TaskPath $taskPath\nUnregister-ScheduledTask -TaskName $name -TaskPath $taskPath -Confirm:$false" : "";
  return powershell([
    principalSid, "$name=" + q(receipt.taskName), "$taskPath=" + q(TASK_PATH),
    "$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value", "if($sid -ne " + q(receipt.ownerId) + "){throw 'OWNER_MISMATCH'}",
    "$task=Get-ScheduledTask -TaskName $name -TaskPath $taskPath -ErrorAction SilentlyContinue",
    "if($null -eq $task){[pscustomobject]@{taskName=$name;action="+q(action)+";verified=$false;absent=$true;state='Absent'}|ConvertTo-Json -Compress;exit 0}", xmlDigest,
    "if($digest -ne " + q(receipt.xmlSha256) + " -or (Get-TaskPrincipalSid $task) -ne $sid -or $task.Principal.RunLevel -ne 'Limited'){throw 'TASK_IDENTITY_CHANGED'}",
    operation, "[pscustomobject]@{taskName=$name;action=" + q(action) + ";verified=$true;state=" + (action === "close" ? "'Absent';absent=$true" : "[string]$task.State") + "}|ConvertTo-Json -Compress",
  ].join("\n"));
}
export async function startMaintenanceTask(receipt) {
  const fresh = await maintenanceTaskPlan(receipt.pins, receipt.role);
  requireImage(fresh.taskName === receipt.taskName && fresh.ownerId === receipt.ownerId, "TASK_PIN_SCOPE_MISMATCH");
  for (const [path, expected] of [[receipt.actionLauncherPath, receipt.actionLauncherSha256], [receipt.actionConfigurationPath, receipt.actionConfigurationSha256]]) {
    requireImage(typeof path === "string" && path.startsWith(fresh.runner + sep) && HASH.test(expected) && (await imageFile(path))?.sha256 === expected, "SCHEDULED_ACTION_BYTES_CHANGED");
  }
  return ownedTask(receipt, "start");
}
// Withdraw the host recovery trigger before closing its Job; a worker only unregisters itself.
export const closeMaintenanceHostTask = receipt => ownedTask(receipt, "close");
export const stopMaintenanceTask = receipt => ownedTask(receipt, "stop");
export const removeMaintenanceTask = receipt => ownedTask(receipt, "remove");
export const maintenanceTaskStatus = receipt => ownedTask(receipt, "status");
export const scheduledTaskPlanDigest = plan => createHash("sha256").update(JSON.stringify(plan)).digest("hex");
