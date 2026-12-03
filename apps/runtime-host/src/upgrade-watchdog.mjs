// Exact existing-watchdog definition handling. No remote tool invokes this module.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { windowsPowerShellEnvironment } from "./windows-powershell-environment.mjs";
export const WATCHDOG_XML_NORMALIZER = String.raw`
function Get-WatchdogDefinitionDigest([xml]$xml,[bool]$originalEnabled) {
  $namespace=$xml.DocumentElement.NamespaceURI
  if($xml.DocumentElement.LocalName -ne 'Task' -or $namespace -ne 'http://schemas.microsoft.com/windows/2004/02/mit/task'){throw 'WATCHDOG_XML_INVALID'}
  $manager=[Xml.XmlNamespaceManager]::new($xml.NameTable);$manager.AddNamespace('d',$namespace)
  $settings=$xml.SelectSingleNode('/d:Task/d:Settings',$manager)
  if($null -eq $settings){throw 'WATCHDOG_XML_INVALID'}
  $enabledNodes=@($settings.SelectNodes('d:Enabled',$manager))
  if($enabledNodes.Count -gt 1){throw 'WATCHDOG_XML_INVALID'}
  foreach($node in $enabledNodes){[void]$settings.RemoveChild($node)}
  $enabled=$xml.CreateElement('Enabled',$namespace);$enabled.InnerText=$originalEnabled.ToString().ToLowerInvariant()
  [void]$settings.AppendChild($enabled)
  $hash=[Security.Cryptography.SHA256]::Create()
  try {return ([BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($xml.OuterXml)))).Replace('-','').ToLowerInvariant()}
  finally {$hash.Dispose()}
}
`;
const q = value => "'" + value.replaceAll("'", "''") + "'";
export function watchdogOperation(plan, operation) {
  if (plan === null) return;
  if (!["check", "pause", "restore"].includes(operation)) throw Object.assign(new Error("INVALID_WATCHDOG_OPERATION"),{code:"INVALID_WATCHDOG_OPERATION"});
  const script = [
    "$ErrorActionPreference='Stop'","$ProgressPreference='SilentlyContinue'",WATCHDOG_XML_NORMALIZER,
    "$name="+q(plan.taskName),"$taskPath="+q(plan.taskPath),
    "$task=Get-ScheduledTask -TaskName $name -TaskPath $taskPath",
    "$xml=[xml](Export-ScheduledTask -TaskName $name -TaskPath $taskPath)",
    "$digest=Get-WatchdogDefinitionDigest $xml "+(plan.enabled?"$true":"$false"),
    "if($digest -ne "+q(plan.xmlSha256)+"){throw 'WATCHDOG_DEFINITION_CHANGED'}",
    ...(operation==="check"?[]:[(operation==="pause"||!plan.enabled?"Disable-ScheduledTask":"Enable-ScheduledTask")+" -TaskName $name -TaskPath $taskPath | Out-Null"]),
    "[Console]::Write('verified')",
  ].join("\n");
  const result=spawnSync(join(process.env.SystemRoot??"C:\\Windows","System32","WindowsPowerShell","v1.0","powershell.exe"),
    ["-NoProfile","-NonInteractive","-EncodedCommand",Buffer.from(script,"utf16le").toString("base64")],
    {env:windowsPowerShellEnvironment(),windowsHide:true,encoding:"utf8",timeout:15000,maxBuffer:8192});
  if(result.status!==0||result.error||result.stdout.trim()!=="verified")throw Object.assign(new Error("WATCHDOG_DEFINITION_CHANGED"),{code:"WATCHDOG_DEFINITION_CHANGED"});
}
