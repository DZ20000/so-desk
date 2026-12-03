import { realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { isAbsolute, parse, resolve } from "node:path";
import type { GatewayRuntimeHandle, GatewayRuntimeOptions } from "@sovereign/gateway/runtime";

export interface SkillHubSettings { readonly root: string; readonly client: string; }
export function normalizeSkillHubSettings(value: unknown): readonly SkillHubSettings[] {
  if (!Array.isArray(value) || value.length > 8) return [];
  const result: SkillHubSettings[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return [];
    const row = entry as Record<string, unknown>;
    if (typeof row.root !== "string" || row.root.length > 4_096 || !isAbsolute(row.root) ||
        /[\u0000-\u001f\u007f]/u.test(row.root) || typeof row.client !== "string" ||
        !/^[a-z0-9][a-z0-9_-]{0,79}$/u.test(row.client)) return [];
    const root = resolve(row.root);
    if (root === parse(root).root) return [];
    const source = {root,client:row.client};
    if (!result.some(current=>skillHubWorkspaceId(current)===skillHubWorkspaceId(source))) result.push(source);
  }
  return result;
}
export function skillHubWorkspaceId(source: SkillHubSettings): string {
  const root = process.platform === "win32" ? resolve(source.root).toLocaleLowerCase("en-US") : resolve(source.root);
  return "skills-hub-" + createHash("sha256").update(root+"\0"+source.client).digest("hex").slice(0,20);
}
/** Only local persisted selections become reachable; the manifest supplies no grants. */
export function skillHubGatewayOptions(sources: readonly SkillHubSettings[]): Pick<GatewayRuntimeOptions,"reachableWorkspaceIds"|"skillHubsByWorkspaceId"> {
  return {
    reachableWorkspaceIds:sources.map(skillHubWorkspaceId),
    skillHubsByWorkspaceId:Object.fromEntries(sources.map(source=>[skillHubWorkspaceId(source),{manifestPath:"manifest.json",client:source.client}])),
  };
}
export async function registerSkillHubWorkspaces(runtime:GatewayRuntimeHandle,sources:readonly SkillHubSettings[]):Promise<string[]>{
  const errors:string[]=[];
  for(const source of sources){
    try {
      const actualRoot=await realpath(source.root);
      const normalize=(path:string)=>process.platform==="win32"?resolve(path).toLocaleLowerCase("en-US"):resolve(path);
      if(normalize(actualRoot)!==normalize(source.root)) throw new Error("The selected Hub root changed.");
      await runtime.registerWorkspace({id:skillHubWorkspaceId(source),root:actualRoot,label:"Skills Hub · "+source.client,externalPermissionProfile:"observe"});
    }
    catch{errors.push("The configured Skills Hub is unavailable: "+source.client);}
  }
  return errors;
}
