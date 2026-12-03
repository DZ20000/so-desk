import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { maintenanceIntentScope } from "./maintenance-main-intent.js";
import { readMaintenanceOwner, type MaintenanceOwner } from "./maintenance-owner.js";

export type MaintenanceMainHandoff =
  | { readonly kind: "none"; readonly scope: string | null }
  | { readonly kind: "captured"; readonly scope: string; readonly resumeTunnel: boolean }
  | { readonly kind: "invalid" };
const KEYS = ["schemaVersion", "transactionId", "generation", "manifestSha256", "resumeTunnel", "capturedAt"];
const MAX_BYTES = 4096;
const missing = (error: unknown) => error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT";
const sameOwner = (a: MaintenanceOwner, b: MaintenanceOwner) => maintenanceIntentScope(a) === maintenanceIntentScope(b) &&
  a.stateDirectory === b.stateDirectory && a.expiresAt === b.expiresAt;

async function readHandoff(owner: MaintenanceOwner): Promise<MaintenanceMainHandoff> {
  const path = join(owner.stateDirectory, "main-handoff.json"), scope = maintenanceIntentScope(owner);
  let observed = false;
  try {
    const before = await lstat(path, { bigint: true }); observed = true;
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || before.size < 1n || before.size > BigInt(MAX_BYTES)) return { kind: "invalid" };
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
      if (length > MAX_BYTES || BigInt(length) !== before.size || after.size !== before.size ||
          after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs || after.nlink !== 1n ||
          !current.isFile() || current.isSymbolicLink() || current.nlink !== 1n || current.dev !== after.dev || current.ino !== after.ino) return { kind: "invalid" };
      const value: unknown = JSON.parse(buffer.subarray(0, length).toString("utf8"));
      if (value === null || typeof value !== "object" || Array.isArray(value)) return { kind: "invalid" };
      const v = value as Record<string, unknown>;
      if (Object.keys(v).length !== KEYS.length || KEYS.some(key => !Object.hasOwn(v, key)) ||
          v.schemaVersion !== "scr.maintenance-main-handoff/v1" || v.transactionId !== owner.transactionId ||
          v.generation !== owner.generation || v.manifestSha256 !== owner.manifestSha256 || typeof v.resumeTunnel !== "boolean" ||
          typeof v.capturedAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(v.capturedAt) ||
          !Number.isFinite(Date.parse(v.capturedAt)) || new Date(v.capturedAt).toISOString() !== v.capturedAt) return { kind: "invalid" };
      return { kind: "captured", scope, resumeTunnel: v.resumeTunnel };
    } finally { await handle.close(); }
  } catch (error) { return !observed && missing(error) ? { kind: "none", scope } : { kind: "invalid" }; }
}

/** Read-only prior connection evidence. It never overrides an explicit operator stop. */
export async function readMaintenanceMainHandoff(userDataPath: string): Promise<MaintenanceMainHandoff> {
  const before = await readMaintenanceOwner(userDataPath);
  if (before.kind === "missing") return { kind: "none", scope: null };
  if (before.kind === "invalid") return { kind: "invalid" };
  const result = await readHandoff(before.owner), after = await readMaintenanceOwner(userDataPath);
  if ((after.kind !== "held" && after.kind !== "released") || !sameOwner(before.owner, after.owner)) return { kind: "invalid" };
  return result;
}

/** Only the fixed worker publishes the original observed connection, before stopping it. */
export async function writeMaintenanceMainHandoff(userDataPath: string, expected: MaintenanceOwner, resumeTunnel: boolean): Promise<boolean> {
  let temporary: string | undefined;
  let identity: { dev: bigint; ino: bigint } | undefined;
  try {
    if (typeof resumeTunnel !== "boolean") return false;
    const before = await readMaintenanceOwner(userDataPath);
    if (before.kind !== "held" || !sameOwner(before.owner, expected)) return false;
    const existing = await readHandoff(before.owner);
    if (existing.kind !== "none") return existing.kind === "captured" && existing.resumeTunnel === resumeTunnel;
    const directory = before.owner.stateDirectory, parent = await lstat(directory, { bigint: true });
    if (!parent.isDirectory() || parent.isSymbolicLink()) return false;
    identity = { dev: parent.dev, ino: parent.ino };
    temporary = join(directory, "main-handoff-" + process.pid + "-" + randomUUID() + ".tmp");
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(JSON.stringify({ schemaVersion: "scr.maintenance-main-handoff/v1",
        transactionId: before.owner.transactionId, generation: before.owner.generation, manifestSha256: before.owner.manifestSha256,
        resumeTunnel, capturedAt: new Date().toISOString() }) + "\n");
      await file.sync();
    } finally { await file.close(); }
    const after = await readMaintenanceOwner(userDataPath), currentParent = await lstat(directory, { bigint: true });
    if (after.kind !== "held" || !sameOwner(before.owner, after.owner) || !currentParent.isDirectory() ||
        currentParent.isSymbolicLink() || currentParent.dev !== parent.dev || currentParent.ino !== parent.ino) return false;
    // Create-only publication: never replace another worker's existing evidence.
    await link(temporary, join(directory, "main-handoff.json"));
    await unlink(temporary); temporary = undefined;
    const saved = await readMaintenanceMainHandoff(userDataPath);
    return saved.kind === "captured" && saved.scope === maintenanceIntentScope(expected) && saved.resumeTunnel === resumeTunnel;
  } catch { return false; }
  finally {
    if (temporary !== undefined && identity !== undefined) {
      const current = await lstat(expected.stateDirectory, { bigint: true }).catch(() => null);
      if (current?.isDirectory() && !current.isSymbolicLink() && current.dev === identity.dev && current.ino === identity.ino)
        await unlink(temporary).catch(() => undefined);
    }
  }
}
