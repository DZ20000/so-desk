import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";

                                   
                                                     
                                 
                                  
                                  
                             
                              
                                             
 
                                   
                                
                                                                   
                                                                                          
                                                                                                   

const KEYS = ["schemaVersion", "transactionId", "manifestSha256", "stateDirectory", "expiresAt", "generation", "owner"]         ;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
function samePath(left        , right        )          {
  return process.platform === "win32" ? resolve(left).toLowerCase() === resolve(right).toLowerCase() : resolve(left) === resolve(right);
}
function localPath(value        )          {
  return isAbsolute(value) && value.length <= 32_000 && !/[\0\r\n]/u.test(value) && !value.startsWith("\\\\") && !value.startsWith("//");
}
async function canonicalDirectory(path        )                   {
  const info = await lstat(path);
  return info.isDirectory() && !info.isSymbolicLink() && samePath(path, await realpath(path));
}
function missing(error         )          {
  return error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT";
}
export function parseMaintenanceOwner(value         , userDataPath        )                          {
  if (!localPath(userDataPath) || value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value                           ;
  if (Object.keys(v).length !== KEYS.length || KEYS.some(key => !Object.hasOwn(v, key)) ||
      v.schemaVersion !== "scr.maintenance-owner/v1" || typeof v.transactionId !== "string" || !UUID.test(v.transactionId) ||
      typeof v.manifestSha256 !== "string" || !/^[a-f0-9]{64}$/u.test(v.manifestSha256) ||
      typeof v.stateDirectory !== "string" || !localPath(v.stateDirectory) ||
      !samePath(v.stateDirectory, join(userDataPath, "maintenance", "transactions", v.transactionId)) ||
      typeof v.expiresAt !== "string" || !TIME.test(v.expiresAt) || !Number.isFinite(Date.parse(v.expiresAt)) ||
      new Date(v.expiresAt).toISOString() !== v.expiresAt ||
      !Number.isSafeInteger(v.generation) || (v.generation          ) < 1 ||
      (v.owner !== "maintenance" && v.owner !== "released")) return null;
  return { schemaVersion: "scr.maintenance-owner/v1", transactionId: v.transactionId, manifestSha256: v.manifestSha256,
    stateDirectory: resolve(v.stateDirectory), expiresAt: v.expiresAt, generation: v.generation          , owner: v.owner };
}
/**
 * The marker is a local routing interlock, never authority to execute a command.
 * Expiry cannot release a half-switched installation. Only the fixed worker may
 * release its exact transaction after stopping the maintenance connector.
 */
export async function readMaintenanceOwner(userDataPath        )                                 {
  if (!localPath(userDataPath)) return { kind: "invalid", reason: "UNSAFE_PATH" };
  const root = resolve(userDataPath), directory = join(root, "maintenance"), path = join(directory, "active.json");
  try {
    if (!await canonicalDirectory(root)) return { kind: "invalid", reason: "UNSAFE_PATH" };
    try { if (!await canonicalDirectory(directory)) return { kind: "invalid", reason: "UNSAFE_PATH" }; }
    catch (error) { if (missing(error)) return { kind: "missing" }; throw error; }
    let before;
    try { before = await lstat(path); }
    catch (error) { if (missing(error)) return { kind: "missing" }; throw error; }
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size < 1 || before.size > 8192 ||
        !samePath(path, await realpath(path))) return { kind: "invalid", reason: "UNSAFE_PATH" };
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await handle.stat();
      if (opened.dev !== before.dev || opened.ino !== before.ino || opened.nlink !== 1) return { kind: "invalid", reason: "UNSAFE_PATH" };
      const bytes = await handle.readFile(), after = await handle.stat();
      if (bytes.length > 8192 || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs)
        return { kind: "invalid", reason: "UNSAFE_PATH" };
      let owner                         ;
      try { owner = parseMaintenanceOwner(JSON.parse(bytes.toString("utf8")), root); }
      catch { return { kind: "invalid", reason: "INVALID_OWNER" }; }
      if (owner === null) return { kind: "invalid", reason: "INVALID_OWNER" };
      if (!await canonicalDirectory(dirname(owner.stateDirectory)) || !await canonicalDirectory(owner.stateDirectory))
        return { kind: "invalid", reason: "UNSAFE_PATH" };
      return owner.owner === "released" ? { kind: "released", owner } : { kind: "held", owner, expired: Date.parse(owner.expiresAt) <= Date.now() };
    } finally { await handle.close(); }
  } catch { return { kind: "invalid", reason: "READ_FAILED" }; }
}
export function maintenanceExternalTrafficAllowed(state                       )          {
  return state.kind === "missing" || state.kind === "released";
}
