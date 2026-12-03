import { randomUUID } from "node:crypto";
import { readMaintenanceMainIntent, maintenanceIntentScope, type MaintenanceConnectionIntent } from "./maintenance-main-intent.js";
import { lstat, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { readMaintenanceOwner } from "./maintenance-owner.js";

export interface MaintenanceMainObservation {
  readonly gatewayEndpoint: string | null;
  readonly phase: string;
  readonly externalConnectionReady: boolean;
  readonly connectionIntent?: MaintenanceConnectionIntent;
}
/** Inert local health evidence, never command authority or an external credential. */
export async function writeMaintenanceMainReady(userDataPath: string, observation: MaintenanceMainObservation): Promise<boolean> {
  let temporary: string | undefined;
  let directory: string | undefined;
  let directoryIdentity: { dev: number; ino: number } | undefined;
  try {
    if (observation.gatewayEndpoint === null) return false;
    const url = new URL(observation.gatewayEndpoint);
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname) ||
        url.pathname !== "/mcp" || url.username || url.password || url.search || url.hash || !url.port) return false;
    const before = await readMaintenanceOwner(userDataPath);
    if (before.kind !== "held" && before.kind !== "released") return false;
    const intent = await readMaintenanceMainIntent(userDataPath);
    if (intent.kind === "invalid" || intent.scope !== maintenanceIntentScope(before.owner)) return false;
    const connectionIntent = intent.kind === "stopped" || observation.connectionIntent === "stopped" ? "stopped" : "resume";
    const owner = before.owner;
    directory = owner.stateDirectory;
    const parent = await lstat(directory);
    if (!parent.isDirectory() || parent.isSymbolicLink()) return false;
    directoryIdentity = { dev: parent.dev, ino: parent.ino };
    const finalPath = join(directory, "main-ready.json");
    try {
      const existing = await lstat(finalPath);
      if (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1) return false;
    } catch (error) {
      if (!(error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error;
    }
    const receipt = {
      schemaVersion: "scr.maintenance-main-ready/v1",
      transactionId: owner.transactionId, generation: owner.generation,
      processId: process.pid, observedAt: new Date().toISOString(),
      gatewayEndpoint: url.toString(), phase: observation.phase,
      connectionIntent,
      externalConnectionReady: before.kind === "released" && connectionIntent === "resume" && observation.externalConnectionReady,
      maintenanceHeld: before.kind === "held",
    };
    temporary = join(directory, "main-ready-" + process.pid + "-" + randomUUID() + ".tmp");
    const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(JSON.stringify(receipt) + "\n"); await handle.sync(); }
    finally { await handle.close(); }
    const after = await readMaintenanceOwner(userDataPath);
    const currentParent = await lstat(directory);
    if ((after.kind !== "held" && after.kind !== "released") || after.kind !== before.kind ||
        after.owner.transactionId !== owner.transactionId || after.owner.generation !== owner.generation ||
        after.owner.manifestSha256 !== owner.manifestSha256 || after.owner.stateDirectory !== owner.stateDirectory ||
        !currentParent.isDirectory() || currentParent.isSymbolicLink() ||
        currentParent.dev !== parent.dev || currentParent.ino !== parent.ino) return false;
    await rename(temporary, finalPath);
    temporary = undefined;
    return true;
  } catch { return false; }
  finally {
    if (temporary !== undefined && directory !== undefined && directoryIdentity !== undefined) {
      const currentParent = await lstat(directory).catch(() => null);
      if (currentParent?.isDirectory() && !currentParent.isSymbolicLink() &&
          currentParent.dev === directoryIdentity.dev && currentParent.ino === directoryIdentity.ino)
        await unlink(temporary).catch(() => undefined);
    }
  }
}
