import { win32 } from "node:path";
import { RuntimeError } from "@sovereign/runtime-core";
import type { ReadTextResult, WorkspaceSkillSummary, WorkspaceSkillsResult, WorkspaceSkillSource } from "./index.js";

/** Trusted host selection. A Hub manifest never grants access to its external sources. */
export interface SkillHubSourceOptions {
  readonly manifestPath: string;
  readonly client: string;
}
export interface SkillHubReader {
  readonly workspaceId: string;
  readonly workspaceRoot: string;
  readonly read: (path: string, maxBytes: number) => Promise<ReadTextResult>;
}
interface HubEntry { readonly name: string; readonly client: string; readonly owner: string; readonly path: string; }
export interface SkillHubSummary extends WorkspaceSkillSummary {
  readonly source: { readonly kind: "skillshare-hub"; readonly client: string; readonly owner: string };
}
export interface SkillHubSkillsResult extends WorkspaceSkillsResult {
  readonly skills: SkillHubSummary[];
  readonly catalog: { readonly kind: "skillshare-hub"; readonly client: string; readonly path: string; readonly sha256: string; readonly entryCount: number };
}
const slash = (path: string): string => path.replace(/\\/gu, "/");
const key = (path: string): string => path.replace(/\\/gu, "/").toLocaleLowerCase("en-US");
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function text(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
}
function errorCode(error: unknown): string {
  return error instanceof RuntimeError ? error.code : "READ_FAILED";
}
function fits(value: unknown, limit: number): boolean { return Buffer.byteLength(JSON.stringify(value), "utf8") <= limit; }
function diagnostic(result: SkillHubSkillsResult, path: string, code: string, maxBytes: number): void {
  result.complete = false;
  result.diagnostics.push({path, code});
  if (!fits(result, maxBytes)) throw new RuntimeError("FILE_TOO_LARGE", "Skill Hub metadata exceeds maxBytes.", 413);
}
function relativeSource(root: string, canonical: string): string {
  if (!win32.isAbsolute(canonical) || /[\u0000-\u001f\u007f]/u.test(canonical)) {
    throw new RuntimeError("INVALID_INPUT", "The Hub source is not an absolute directory.", 400);
  }
  const relative = win32.relative(root, win32.join(canonical, "SKILL.md"));
  if (!relative || win32.isAbsolute(relative) || relative.split(/[\\/]/u).includes("..")) {
    throw new RuntimeError("PATH_ESCAPE", "The Hub source is outside this authorized workspace.", 403);
  }
  return slash(relative);
}
async function catalog(reader: SkillHubReader, source: SkillHubSourceOptions) {
  if (!text(source.client, 80) || !text(source.manifestPath, 4_096)) {
    throw new RuntimeError("INVALID_INPUT", "A configured Hub manifest and client are required.", 400);
  }
  const manifest = await reader.read(source.manifestPath, 262_144);
  let parsed: unknown;
  try { parsed = JSON.parse(manifest.content.replace(/^\uFEFF/u, "")); }
  catch { throw new RuntimeError("INVALID_INPUT", "The configured Hub manifest is not JSON.", 400); }
  if (!record(parsed) || parsed.schema !== 1 || parsed.state !== "activated" ||
      !Array.isArray(parsed.entries) || parsed.entries.length > 5_000) {
    throw new RuntimeError("INVALID_INPUT", "The configured Hub manifest is not an activated supported catalog.", 400);
  }
  const entries: HubEntry[] = [], rejected: {path:string;code:string}[] = [];
  let entryCount = 0;
  for (const entry of parsed.entries) {
    if (!record(entry) || entry.client !== source.client) continue;
    entryCount++;
    if (!text(entry.name, 160) || !text(entry.owner, 80) || !text(entry.canonical, 4_096) || (entry.status !== "ok" && entry.status !== "budget")) {
      rejected.push({path: text(entry.name,160) ? entry.name : source.manifestPath, code:"CATALOG_ENTRY_INVALID"}); continue;
    }
    try { entries.push({name:entry.name,client:source.client,owner:entry.owner,path:relativeSource(reader.workspaceRoot,entry.canonical)}); }
    catch (error) { rejected.push({path:entry.name,code:errorCode(error) === "PATH_ESCAPE" ? "SOURCE_NOT_AUTHORIZED" : errorCode(error)}); }
  }
  entries.sort((a,b)=>a.name.localeCompare(b.name)||a.path.localeCompare(b.path));
  return {manifest,entries,rejected,entryCount};
}

export async function listSkillHubCatalog(
  reader: SkillHubReader, source: SkillHubSourceOptions, root: string | undefined, maxSkills: number, maxBytes: number,
  configuredSources: readonly WorkspaceSkillSource[] = [],
): Promise<SkillHubSkillsResult> {
  if (root !== undefined && root !== "") throw new RuntimeError("POLICY_DENIED", "Hub discovery uses its configured manifest; root cannot select another source.", 403);
  const loaded = await catalog(reader,source);
  const result: SkillHubSkillsResult = {
    schemaVersion:"scr.workspace-skills/v1",workspaceId:reader.workspaceId,roots:[""],skills:[],complete:true,diagnostics:[],
    ...(configuredSources.length === 0 ? {} : {configuredSources}),
    catalog:{kind:"skillshare-hub",client:source.client,path:slash(loaded.manifest.relativePath),sha256:loaded.manifest.sha256,entryCount:loaded.entryCount},
  };
  for (const rejected of loaded.rejected) diagnostic(result,rejected.path,rejected.code,maxBytes);
  const seen=new Set<string>();
  for (const entry of loaded.entries) {
    if(seen.has(key(entry.path))) continue;
    seen.add(key(entry.path));
    if(result.skills.length>=maxSkills){diagnostic(result,entry.path,"SKILL_LIMIT",maxBytes);break;}
    let read:ReadTextResult;
    // The manifest scan budget covers an entire skill directory, not this instruction file.
    try{read=await reader.read(entry.path,262_144);}
    catch(error){diagnostic(result,entry.path,errorCode(error),maxBytes);continue;}
    const characters=Array.from(read.content.trim());
    const skill:SkillHubSummary={name:entry.name,root:"",relativePath:slash(read.relativePath),bytes:read.bytes,sha256:read.sha256,
      preview:{type:"text",text:characters.slice(0,600).join(""),truncated:characters.length>600},
      source:{kind:"skillshare-hub",client:entry.client,owner:entry.owner}};
    if(!fits({...result,skills:[...result.skills,skill]},maxBytes)){diagnostic(result,entry.path,"RESPONSE_LIMIT",maxBytes);break;}
    result.skills.push(skill);
  }
  if(!fits(result,maxBytes)) throw new RuntimeError("FILE_TOO_LARGE","Skill Hub result exceeds maxBytes.",413);
  return result;
}
export async function readSkillHubEntry(
  reader:SkillHubReader, source:SkillHubSourceOptions, path:string, maxBytes:number, expectedSha256?:string,
) {
  const loaded=await catalog(reader,source);
  const selected=loaded.entries.find(entry=>key(entry.path)===key(path));
  if(!selected) throw new RuntimeError("POLICY_DENIED","The skill is not an authorized entry for this Hub client.",403);
  const read=await reader.read(selected.path,maxBytes);
  if(expectedSha256!==undefined&&read.sha256!==expectedSha256) throw new RuntimeError("STALE_HASH","The skill changed after discovery; list or read it again.",409);
  return {...read,relativePath:slash(read.relativePath),schemaVersion:"scr.skill/v1" as const,root:"",
    source:{kind:"skillshare-hub" as const,client:selected.client,owner:selected.owner},
    catalog:{path:slash(loaded.manifest.relativePath),sha256:loaded.manifest.sha256}};
}
