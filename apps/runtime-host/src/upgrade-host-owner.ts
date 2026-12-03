import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, realpath, rename } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { join, resolve } from "node:path";
import { maintenanceExternalTrafficAllowed, parseMaintenanceOwner, readMaintenanceOwner, type MaintenanceOwner } from "@sovereign/control-plane";
import { MaintenanceError } from "@sovereign/update-core";

async function ownerMutationLease(userDataPath: string): Promise<Server> {
  const path = process.platform === "win32" ? resolve(userDataPath).toLowerCase() : resolve(userDataPath);
  const digest = createHash("sha256").update(path).digest("hex").slice(0, 40);
  const address = process.platform === "win32" ? "\\\\.\\pipe\\sovereign-maintenance-owner-" + digest
    : process.platform === "linux" ? "\0sovereign-maintenance-owner-" + digest : join(userDataPath, "maintenance", ".mutation.sock");
  const lease = createServer(socket => socket.destroy());
  await new Promise<void>((resolveLease, reject) => {
    lease.once("error", () => reject(new MaintenanceError("OWNER_BUSY", "Another fixed maintenance worker is changing the connection owner.")));
    lease.listen(address, resolveLease);
  });
  return lease;
}
function matches(left: MaintenanceOwner, right: MaintenanceOwner): boolean {
  return left.transactionId === right.transactionId && left.manifestSha256 === right.manifestSha256 &&
    left.generation === right.generation && left.expiresAt === right.expiresAt && left.stateDirectory === right.stateDirectory;
}
async function publishOwner(userDataPath: string, owner: MaintenanceOwner): Promise<void> {
  const directory = join(userDataPath, "maintenance"), temporary = join(directory, ".owner-" + randomUUID() + ".tmp");
  const file = await open(temporary, "wx", 0o600);
  try { await file.writeFile(JSON.stringify(owner) + "\n", "utf8"); await file.sync(); } finally { await file.close(); }
  await rename(temporary, join(directory, "active.json"));
}
async function mutate(userDataPath: string, value: MaintenanceOwner, action: "begin" | "recover" | "release"): Promise<MaintenanceOwner> {
  const owner = parseMaintenanceOwner(value, userDataPath);
  if (owner === null || owner.owner !== "maintenance") throw new MaintenanceError("INVALID_OWNER", "The fixed transaction owner is invalid.");
  // The current-user preparation step has already created this canonical private transaction directory.
  // Reading it through the shared guard prevents linked parents or malformed prior authority from being overwritten.
  const info = await lstat(owner.stateDirectory), canonical = await realpath(owner.stateDirectory);
  const expected = resolve(owner.stateDirectory);
  if (!info.isDirectory() || info.isSymbolicLink() || (process.platform === "win32" ? canonical.toLowerCase() !== expected.toLowerCase() : canonical !== expected)) {
    throw new MaintenanceError("UNSAFE_PATH", "The fixed transaction directory is not canonical.");
  }
  const initial = await readMaintenanceOwner(userDataPath);
  if (initial.kind === "invalid") throw new MaintenanceError(initial.reason, "Maintenance ownership requires a valid local profile.");
  await mkdir(join(userDataPath, "maintenance"), { recursive: true, mode: 0o700 });
  const lease = await ownerMutationLease(userDataPath);
  try {
    const state = await readMaintenanceOwner(userDataPath);
    if (state.kind === "invalid") throw new MaintenanceError(state.reason, "Maintenance ownership is blocked by invalid local state.");
    if (action === "release") {
      if (state.kind === "released" && matches(state.owner, owner)) return state.owner;
      if (state.kind !== "held" || !matches(state.owner, owner)) throw new MaintenanceError("OWNER_MISMATCH", "Only this exact fixed owner may release the connection.");
      const released = { ...owner, owner: "released" as const }; await publishOwner(userDataPath, released); return released;
    }
    if (state.kind === "held") {
      if (!matches(state.owner, owner)) throw new MaintenanceError("OWNER_BUSY", "Another fixed transaction retains the connection.");
      return state.owner;
    }
    if (action === "recover") {
      if (state.kind !== "released" || !matches(state.owner, owner)) throw new MaintenanceError("OWNER_MISMATCH", "Recovery cannot reclaim another transaction.");
    } else {
      if (!maintenanceExternalTrafficAllowed(state) || owner.generation !== (state.kind === "missing" ? 1 : state.owner.generation + 1) ||
          Date.parse(owner.expiresAt) <= Date.now() || Date.parse(owner.expiresAt) > Date.now() + 24 * 3_600_000) {
        throw new MaintenanceError("OWNER_MISMATCH", "The local owner generation or authorization window changed.");
      }
    }
    await publishOwner(userDataPath, owner);
    const checked = await readMaintenanceOwner(userDataPath);
    if (checked.kind !== "held" || !matches(checked.owner, owner)) throw new MaintenanceError("OWNER_MISMATCH", "The published maintenance owner could not be verified.");
    return owner;
  } finally { await new Promise<void>((done) => lease.close(() => done())); }
}
/** Local fixed worker only. No ownership mutation is exposed through MCP. */
export const acquireMaintenanceOwnership = (userDataPath: string, owner: MaintenanceOwner) => mutate(userDataPath, owner, "begin");
/** Call only after the exact failed candidate has stopped; this never changes the fixed transaction. */
export const recoverMaintenanceOwnership = (userDataPath: string, owner: MaintenanceOwner) => mutate(userDataPath, owner, "recover");
/** Call only after the owned maintenance connector has stopped and its release is durable. */
export const releaseMaintenanceOwnership = (userDataPath: string, owner: MaintenanceOwner) => mutate(userDataPath, owner, "release");
