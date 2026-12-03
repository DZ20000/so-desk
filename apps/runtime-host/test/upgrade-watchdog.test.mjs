import assert from "node:assert/strict";import{test}from"node:test";import{spawnSync}from"node:child_process";import{join}from"node:path";
import{WATCHDOG_XML_NORMALIZER}from"../src/upgrade-watchdog.mjs";
test("watchdog definition canonicalizes omitted and inserted Enabled without changing other authority",{skip:process.platform!=="win32"},()=>{
 const prefix='<Task xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task"><Settings>',suffix='</Settings><Actions><Exec><Command>fixed.exe</Command></Exec></Actions></Task>';
 const values=[prefix+'<Hidden>false</Hidden><Priority>7</Priority>'+suffix,prefix+'<Enabled>false</Enabled><Hidden>false</Hidden><Priority>7</Priority>'+suffix,prefix+'<Hidden>false</Hidden><Enabled>true</Enabled><Priority>7</Priority>'+suffix,prefix+'<Hidden>false</Hidden><Priority>8</Priority>'+suffix];
 const script="$ErrorActionPreference='Stop'\n"+WATCHDOG_XML_NORMALIZER+"\n$values=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+Buffer.from(JSON.stringify(values)).toString("base64")+"'))|ConvertFrom-Json\n$result=@();foreach($value in $values){$result+=Get-WatchdogDefinitionDigest ([xml]$value) $true};ConvertTo-Json -InputObject $result -Compress";
 const r=spawnSync(join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe"),["-NoProfile","-NonInteractive","-EncodedCommand",Buffer.from(script,"utf16le").toString("base64")],{windowsHide:true,encoding:"utf8",timeout:10000});
 assert.equal(r.status,0,r.stderr);const digests=JSON.parse(r.stdout);assert.equal(digests[0],digests[1]);assert.equal(digests[0],digests[2]);assert.notEqual(digests[0],digests[3]);
});
