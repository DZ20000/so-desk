import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { maintenanceExternalTrafficAllowed, readMaintenanceOwner, type MaintenanceOwner } from "./maintenance-owner.js";

export type MaintenanceConnectionIntent = "resume" | "stopped";
export type MaintenanceMainIntent = { readonly kind: "none" | "resume" | "stopped" | "invalid"; readonly scope?: string | null; readonly tunnelIntent?: boolean | null };
export const maintenanceIntentScope = (owner: MaintenanceOwner) => owner.transactionId + ":" + owner.generation + ":" + owner.manifestSha256;
const KEYS = ["schemaVersion", "transactionId", "generation", "manifestSha256", "connectionIntent", "updatedAt"];
const MAX_BYTES = 4096;
const missing = (error: unknown) => error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT";
const sameOwner = (left: MaintenanceOwner, right: MaintenanceOwner) =>
  left.transactionId === right.transactionId && left.generation === right.generation &&
  left.manifestSha256 === right.manifestSha256 && left.stateDirectory === right.stateDirectory;

async function readIntent(owner: MaintenanceOwner): Promise<MaintenanceMainIntent> {
  const path = join(owner.stateDirectory, "main-intent.json");
  let observed = false;
  try {
    const before = await lstat(path, { bigint: true });
    observed = true;
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || before.size > BigInt(MAX_BYTES)) return { kind: "invalid" };
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await handle.stat({ bigint: true });
      if (opened.dev !== before.dev || opened.ino !== before.ino || opened.nlink !== 1n || opened.size !== before.size) return { kind: "invalid" };
      const buffer = Buffer.alloc(MAX_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const part = await handle.read(buffer, length, buffer.length - length, length);
        if (part.bytesRead === 0) break;
        length += part.bytesRead;
      }
      const after = await handle.stat({ bigint: true }), current = await lstat(path, { bigint: true });
      if (length > MAX_BYTES || BigInt(length) !== before.size || after.dev !== before.dev || after.ino !== before.ino ||
          after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs ||
          after.nlink !== 1n || !current.isFile() || current.isSymbolicLink() || current.nlink !== 1n || current.dev !== after.dev || current.ino !== after.ino) return { kind: "invalid" };
      const value: unknown = JSON.parse(buffer.subarray(0, length).toString("utf8"));
      if (value === null || typeof value !== "object" || Array.isArray(value)) return { kind: "invalid" };
      const v = value as Record<string, unknown>;
      const legacy = v.schemaVersion === "scr.maintenance-main-intent/v1";
      const keys = legacy ? KEYS : [...KEYS, "tunnelIntent"];
      if (Object.keys(v).length !== keys.length || keys.some(key => !Object.hasOwn(v, key)) ||
          (!legacy && (v.schemaVersion !== "scr.maintenance-main-intent/v2" || (v.tunnelIntent !== null && typeof v.tunnelIntent !== "boolean"))) || typeof v.transactionId !== "string" ||
          !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(v.transactionId) ||
          !Number.isSafeInteger(v.generation) || (v.generation as number) < 1 ||
          typeof v.manifestSha256 !== "string" || !/^[a-f0-9]{64}$/u.test(v.manifestSha256) ||
          !["resume", "stopped"].includes(v.connectionIntent as string) ||
          typeof v.updatedAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(v.updatedAt) ||
          (!Number.isFinite(Date.parse(v.updatedAt)) || new Date(v.updatedAt).toISOString() !== v.updatedAt)) return { kind: "invalid" };
      if (v.transactionId !== owner.transactionId || v.generation !== owner.generation || v.manifestSha256 !== owner.manifestSha256) return { kind: "none" };
      return { kind: v.connectionIntent as MaintenanceConnectionIntent,
        tunnelIntent: legacy ? (v.connectionIntent === "stopped" ? false : null) : v.tunnelIntent as boolean | null };
    } finally { await handle.close(); }
  } catch (error) { return { kind: !observed && missing(error) ? "none" : "invalid" }; }
}

export async function readMaintenanceMainIntent(userDataPath: string): Promise<MaintenanceMainIntent> {
  const before = await readMaintenanceOwner(userDataPath);
  if (before.kind === "missing") return { kind: "none", scope: null };
  if (before.kind === "invalid") return { kind: "invalid" };
  const result = await readIntent(before.owner);
  const after = await readMaintenanceOwner(userDataPath);
  if ((after.kind !== "held" && after.kind !== "released") || !sameOwner(before.owner, after.owner)) return { kind: "invalid" };
  return { ...result, scope: maintenanceIntentScope(before.owner) };
}

export async function maintenanceMainExternalTrafficAllowed(userDataPath: string): Promise<boolean> {
  const intent = await readMaintenanceMainIntent(userDataPath);
  const state = await readMaintenanceOwner(userDataPath);
  return maintenanceExternalTrafficAllowed(state) && (intent.kind === "none" || intent.kind === "resume") &&
    intent.scope === (state.kind === "released" ? maintenanceIntentScope(state.owner) : null);
}

/** A stopped transaction survives a restart. Ordinary Stop never changes global auto-start policy. */
export async function writeMaintenanceMainIntent(userDataPath: string, intent: MaintenanceConnectionIntent, allowReleasedCreation = false, tunnelIntent: boolean | null = null): Promise<boolean> {
  let temporary: string | undefined, directory: string | undefined;
  let identity: { dev: bigint; ino: bigint } | undefined;
  try {
    if ((intent !== "resume" && intent !== "stopped") || (tunnelIntent !== null && typeof tunnelIntent !== "boolean")) return false;
    const before = await readMaintenanceOwner(userDataPath);
    if (before.kind === "missing") return true;
    if (before.kind === "invalid") return false;
    const existing = await readIntent(before.owner);
    if (existing.kind === "invalid") return false;
    // Starting Gemini or the local runtime does not implicitly start an official tunnel.
    const savedTunnelIntent = intent === "stopped" ? false : tunnelIntent ?? existing.tunnelIntent ?? null;
    if (before.kind === "released" && existing.kind === "none" && !allowReleasedCreation) return true;
    directory = before.owner.stateDirectory;
    const parent = await lstat(directory, { bigint: true });
    if (!parent.isDirectory() || parent.isSymbolicLink()) return false;
    identity = { dev: parent.dev, ino: parent.ino };
    const finalPath = join(directory, "main-intent.json");
    const original = await lstat(finalPath, { bigint: true }).catch(error => { if (missing(error)) return null; throw error; });
    if (original !== null && (!original.isFile() || original.isSymbolicLink() || original.nlink !== 1n)) return false;
    temporary = join(directory, "main-intent-" + process.pid + "-" + randomUUID() + ".tmp");
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify({ schemaVersion: "scr.maintenance-main-intent/v2",
        transactionId: before.owner.transactionId, generation: before.owner.generation,
        manifestSha256: before.owner.manifestSha256, connectionIntent: intent, tunnelIntent: savedTunnelIntent, updatedAt: new Date().toISOString() }) + "\n");
      await handle.sync();
    } finally { await handle.close(); }
    const after = await readMaintenanceOwner(userDataPath), currentParent = await lstat(directory, { bigint: true });
    const current = await lstat(finalPath, { bigint: true }).catch(error => { if (missing(error)) return null; throw error; });
    if ((after.kind !== "held" && after.kind !== "released") || !sameOwner(before.owner, after.owner) ||
        !currentParent.isDirectory() || currentParent.isSymbolicLink() || currentParent.dev !== parent.dev || currentParent.ino !== parent.ino ||
        (original === null ? current !== null : current === null || current.isSymbolicLink() || current.nlink !== 1n ||
          current.dev !== original.dev || current.ino !== original.ino || current.mtimeNs !== original.mtimeNs || current.ctimeNs !== original.ctimeNs)) return false;
    await rename(temporary, finalPath);
    temporary = undefined;
    return true;
  } catch { return false; }
  finally {
    if (temporary !== undefined && directory !== undefined && identity !== undefined) {
      const current = await lstat(directory, { bigint: true }).catch(() => null);
      if (current?.isDirectory() && !current.isSymbolicLink() && current.dev === identity.dev && current.ino === identity.ino)
        await unlink(temporary).catch(() => undefined);
    }
  }
}
