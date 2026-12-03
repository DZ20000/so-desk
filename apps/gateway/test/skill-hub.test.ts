import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { SkillHubSkillsResult } from "@sovereign/windows-adapter";
import { startGatewayRuntime } from "../src/runtime.js";

const cleanup: Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
async function put(root:string,path:string,content:string){const file=join(root,path);await mkdir(dirname(file),{recursive:true});await writeFile(file,content);}
async function fixture(){
  const container=await mkdtemp(join(tmpdir(),"so-skill-hub-"));
  cleanup.push(()=>rm(container,{recursive:true,force:true}));
  const root=join(container,"hub"),outside=join(container,"outside");await Promise.all([mkdir(root),mkdir(outside)]);
  const token=randomBytes(32).toString("base64url");
  const runtime=await startGatewayRuntime({bearerToken:token,workspaceRoot:root,workspaceId:"hub",port:0,
    auditPath:join(container,"audit.sqlite"),runPath:join(container,"runs.sqlite"),toolPackConfigPath:join(container,"packs.json"),
    serenaProfilePath:join(container,"semantic"),watchToolPacks:false,runCompletionNotificationsEnabled:false,
    externalPermissionProfile:"observe",skillHubsByWorkspaceId:{hub:{manifestPath:"manifest.json",client:"codex"}}});
  cleanup.push(()=>runtime.stop());
  const client=new Client({name:"skill-hub-fixture",version:"1.0.0"});
  await client.connect(new StreamableHTTPClientTransport(new URL(runtime.endpoint),{requestInit:{headers:{Authorization:"Bearer "+token}}}) as unknown as Transport);
  cleanup.push(()=>client.close());
  const call=(name:string,args:Record<string,unknown>={})=>client.callTool({name,arguments:args});
  const manifest=(entries:unknown[])=>put(root,"manifest.json",JSON.stringify({schema:1,state:"activated",entries}));
  const entry=(name:string,client="codex",owner="hub",canonical=join(root,"objects",name,client))=>({name,client,owner,canonical,status:"ok"});
  return {root,outside,call,manifest,entry};
}
function value<T>(reply:Awaited<ReturnType<Client["callTool"]>>):T{
  expect(reply.isError).not.toBe(true);return (reply.structuredContent as {result:T}).result;
}
it("uses the existing Hub catalog, preserves selected variants and validates current file identity over real MCP",async()=>{
  const f=await fixture();
  await put(f.root,"objects/style/codex/SKILL.md","Codex variant.");
  await put(f.root,"objects/style/claude/SKILL.md","Claude variant.");
  await put(f.root,"objects/shared/shared/SKILL.md","Shared source.");
  await put(f.root,"objects/taste/codex/SKILL.md","Detailed instructions.\n".padEnd(88_487,"x"));
  await f.manifest([f.entry("style"),f.entry("style","claude"),f.entry("shared","codex","hub",join(f.root,"objects/shared/shared")),{...f.entry("taste"),status:"budget"}]);
  const listed=value<SkillHubSkillsResult>(await f.call("skills.list"));
  expect(listed).toMatchObject({workspaceId:"hub",complete:true,catalog:{kind:"skillshare-hub",client:"codex",entryCount:3}});
  expect(listed.skills.map(s=>s.name)).toEqual(["shared","style","taste"]);
  expect(listed.skills[2]).toMatchObject({bytes:88_487,preview:{truncated:true}});
  expect(value(await f.call("skills.read",{path:listed.skills[2]!.relativePath,maxBytes:262_144,expectedSha256:listed.skills[2]!.sha256}))).toMatchObject({bytes:88_487});
  expect(listed.skills[1]).toMatchObject({relativePath:"objects/style/codex/SKILL.md",source:{client:"codex",owner:"hub"}});
  expect(value(await f.call("skills.read",{path:listed.skills[1]!.relativePath,expectedSha256:listed.skills[1]!.sha256}))).toMatchObject({content:"Codex variant."});
  expect((await f.call("skills.read",{path:"objects/style/claude/SKILL.md"})).isError).toBe(true);
  await put(f.root,"objects/style/codex/SKILL.md","Changed source.");
  expect(JSON.stringify(await f.call("skills.read",{path:listed.skills[1]!.relativePath,expectedSha256:listed.skills[1]!.sha256}))).toContain("STALE_HASH");
  await f.manifest([]);
  expect((await f.call("skills.read",{path:listed.skills[1]!.relativePath})).isError).toBe(true);
  expect((await f.call("files.create",{path:"no-write.txt",content:"denied"})).isError).toBe(true);
  expect(JSON.stringify(await f.call("skills.list",{workspaceId:"not-authorized"}))).toContain("WORKSPACE_NOT_FOUND");
});
it("does not turn canonical paths or distribution junctions into new workspace grants",async()=>{
  const f=await fixture();
  await put(f.outside,"secret/SKILL.md","Never disclosed external source.");
  await put(f.root,"objects/good/codex/SKILL.md","Approved source.");
  await mkdir(join(f.root,"objects/linked"),{recursive:true});
  await symlink(join(f.outside,"secret"),join(f.root,"objects/linked/codex"),"junction");
  await f.manifest([f.entry("good"),f.entry("linked"),{...f.entry("external","codex","project",join(f.outside,"secret")),status:"budget"}]);
  const listed=value<SkillHubSkillsResult>(await f.call("skills.list"));
  expect(listed.skills.map(s=>s.name)).toEqual(["good"]);
  expect(listed.complete).toBe(false);
  expect(listed.diagnostics).toEqual(expect.arrayContaining([
    {path:"external",code:"SOURCE_NOT_AUTHORIZED"},
    {path:"objects/linked/codex/SKILL.md",code:"PATH_SYMLINK"},
  ]));
  expect(JSON.stringify(listed)).not.toContain("Never disclosed");
  expect((await f.call("skills.list",{root:"objects"})).isError).toBe(true);
  expect((await f.call("skills.read",{path:"../outside/secret/SKILL.md"})).isError).toBe(true);
});
