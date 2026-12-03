import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, unlink } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { dirname, join, resolve } from "node:path";
import { canonicalReleaseJson, releaseSha256 } from "./manifest.js";
import { MaintenanceError, maintenanceLocalPath, maintenanceManifestDigest, maintenanceRecord, parseMaintenanceManifest, type MaintenanceManifest } from "./maintenance-manifest.js";

const RECORD_NAME = /^\d{8}\.json$/u;
const TEMP_NAME = /^\.write-[a-f0-9-]{36}\.tmp$/u;
const MAX_RECORDS = 512;
const MAX_FILE_BYTES = 16_384;
interface JournalRecord {
  readonly schemaVersion: "scr.maintenance-journal/v1";
  readonly sequence: number;
  readonly manifestSha256: string;
  readonly previousSha256: string | null;
  readonly event: unknown;
  readonly sha256: string;
}
function samePath(a: string, b: string): boolean {
  return process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
}
function sameFile(a: Stats, b: Stats): boolean { return a.dev === b.dev && a.ino === b.ino; }
async function readRegular(path: string): Promise<string> {
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size < 1 || before.size > MAX_FILE_BYTES ||
      !samePath(path, await realpath(path))) throw new MaintenanceError("UNSAFE_JOURNAL", "Maintenance journal file is not a bounded, unlinked regular file.");
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    if (!sameFile(before, opened) || opened.nlink !== 1) throw new MaintenanceError("UNSAFE_JOURNAL", "Maintenance journal file identity changed.");
    const text = await handle.readFile("utf8"), after = await handle.stat();
    if (opened.size !== after.size || opened.mtimeMs !== after.mtimeMs || opened.ctimeMs !== after.ctimeMs) {
      throw new MaintenanceError("UNSAFE_JOURNAL", "Maintenance journal file changed during reading.");
    }
    return text;
  } finally { await handle.close(); }
}
async function privateDirectory(path: string): Promise<string> {
  let ancestor = path;
  for (let count = 0; count < 256; count += 1) {
    try {
      const info = await lstat(ancestor);
      if (!info.isDirectory() || info.isSymbolicLink() || !samePath(ancestor, await realpath(ancestor))) throw new MaintenanceError("UNSAFE_JOURNAL", "Maintenance journal parent traverses a link.");
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(ancestor) === ancestor || count === 255) throw error;
      ancestor = dirname(ancestor);
    }
  }
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path), canonical = await realpath(path);
  if (!info.isDirectory() || info.isSymbolicLink() || !samePath(path, canonical)) {
    throw new MaintenanceError("UNSAFE_JOURNAL", "Maintenance journal directory traverses a link.");
  }
  return canonical;
}
/** An OS-held lease has no stale lock file to delete after a process crash. It does not serve operations. */
async function ownerLease(directory: string): Promise<Server> {
  const digest = createHash("sha256").update(process.platform === "win32" ? directory.toLowerCase() : directory).digest("hex").slice(0,40);
  const address = process.platform === "win32" ? "\\\\.\\pipe\\sovereign-maintenance-" + digest
    : process.platform === "linux" ? "\0sovereign-maintenance-" + digest : join(directory, ".owner.sock");
  const server = createServer(socket => socket.destroy());
  await new Promise<void>((resolveLease, reject) => {
    server.once("error", () => reject(new MaintenanceError("OWNER_BUSY", "Another maintenance process owns this transaction.")));
    server.listen(address, () => resolveLease());
  });
  return server;
}
/** Immutable, flushed records are published with rename under one OS-held owner lease. */
export class MaintenanceJournal {
  readonly events: unknown[] = [];
  #lastSha256: string | null = null;
  #closed = false;
  private constructor(readonly directory: string, readonly manifest: MaintenanceManifest, readonly digest: string, readonly lease: Server) {}
  static async open(directory: string, manifestInput: unknown, ownerId: string): Promise<MaintenanceJournal> {
    const manifest = parseMaintenanceManifest(manifestInput);
    if (manifest.ownerId !== ownerId) throw new MaintenanceError("OWNER_MISMATCH", "Maintenance transaction belongs to another local user.");
    const root = await privateDirectory(maintenanceLocalPath(directory));
    const lease = await ownerLease(root);
    const journal = new MaintenanceJournal(root, manifest, maintenanceManifestDigest(manifest), lease);
    try { await journal.#read(); return journal; }
    catch (error) { await journal.close(); throw error; }
  }
  async #read(): Promise<void> {
    const entries = await readdir(this.directory, { withFileTypes: true });
    if (entries.length > MAX_RECORDS + 32) throw new MaintenanceError("JOURNAL_LIMIT", "Maintenance journal exceeds its entry bound.");
    for (const item of entries) {
      if (item.name === ".owner.sock" && process.platform !== "win32" && process.platform !== "linux") continue;
      if (!item.isFile() || item.isSymbolicLink() || (!RECORD_NAME.test(item.name) && !TEMP_NAME.test(item.name) && item.name !== "manifest.json")) {
        throw new MaintenanceError("UNSAFE_JOURNAL", "Maintenance journal contains an unexpected entry.");
      }
    }
    const hasManifest = entries.some(entry => entry.name === "manifest.json");
    if (hasManifest) {
      const recorded = parseMaintenanceManifest(JSON.parse(await readRegular(join(this.directory, "manifest.json"))));
      if (maintenanceManifestDigest(recorded) !== this.digest) throw new MaintenanceError("MANIFEST_MISMATCH", "Maintenance journal is pinned to another manifest.");
    } else {
      if (entries.some(entry => RECORD_NAME.test(entry.name))) throw new MaintenanceError("JOURNAL_CORRUPT", "Maintenance journal lost its manifest.");
      await this.#publish("manifest.json", canonicalReleaseJson(this.manifest));
    }
    for (const name of entries.map(entry => entry.name).filter(name => RECORD_NAME.test(name)).sort()) {
      if (name !== String(this.events.length + 1).padStart(8, "0") + ".json") throw new MaintenanceError("JOURNAL_CORRUPT", "Maintenance journal has a missing or reordered record.");
      const v = maintenanceRecord(JSON.parse(await readRegular(join(this.directory, name))), ["schemaVersion", "sequence", "manifestSha256", "previousSha256", "event", "sha256"], "Journal record");
      const { sha256, ...unsigned } = v;
      if (v.schemaVersion !== "scr.maintenance-journal/v1" || v.sequence !== this.events.length + 1 ||
          v.manifestSha256 !== this.digest || v.previousSha256 !== this.#lastSha256 ||
          typeof sha256 !== "string" || releaseSha256(canonicalReleaseJson(unsigned)) !== sha256) {
        throw new MaintenanceError("JOURNAL_CORRUPT", "Maintenance journal failed its manifest, sequence or checksum check.");
      }
      this.events.push(v.event); this.#lastSha256 = sha256;
    }
  }
  async #publish(name: string, content: string): Promise<void> {
    if (this.#closed) throw new MaintenanceError("JOURNAL_CLOSED", "Maintenance journal is closed.");
    if (!samePath(this.directory, await realpath(this.directory))) throw new MaintenanceError("UNSAFE_JOURNAL", "Maintenance journal directory changed.");
    const temporary = join(this.directory, ".write-" + randomUUID() + ".tmp");
    const target = join(this.directory, name);
    try {
      try { await lstat(target); throw new MaintenanceError("JOURNAL_CONFLICT", "Maintenance journal record already exists."); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      const handle = await open(temporary, "wx", 0o600);
      try { await handle.writeFile(content + "\n", "utf8"); await handle.sync(); } finally { await handle.close(); }
      await rename(temporary, target);
      // Windows does not expose directory fsync; file bytes are flushed before the atomic rename.
      if (process.platform !== "win32") {
        const directory = await open(this.directory, "r");
        try { await directory.sync(); } finally { await directory.close(); }
      }
    } finally { await unlink(temporary).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }); }
  }
  async append(event: unknown): Promise<number> {
    if (this.events.length >= MAX_RECORDS) throw new MaintenanceError("JOURNAL_LIMIT", "Maintenance journal is full.");
    const unsigned = { schemaVersion: "scr.maintenance-journal/v1" as const, sequence: this.events.length + 1, manifestSha256: this.digest, previousSha256: this.#lastSha256, event };
    const record: JournalRecord = { ...unsigned, sha256: releaseSha256(canonicalReleaseJson(unsigned)) };
    const content = canonicalReleaseJson(record);
    if (Buffer.byteLength(content) > MAX_FILE_BYTES - 1) throw new MaintenanceError("JOURNAL_LIMIT", "Maintenance record exceeds its size limit.");
    try { await this.#publish(String(record.sequence).padStart(8, "0") + ".json", content); }
    catch (error) {
      if (["EIO", "ENOSPC", "EDQUOT"].includes((error as NodeJS.ErrnoException).code ?? "")) {
        throw new MaintenanceError("JOURNAL_WRITE_FAILED", "Diagnostic storage cannot record the transition; fixed local recovery remains required.");
      }
      throw error;
    }
    this.events.push(event); this.#lastSha256 = record.sha256;
    return record.sequence;
  }
  async close(): Promise<void> {
    if (this.#closed) return; this.#closed = true;
    await new Promise<void>((resolveClose, reject) => this.lease.close(error => error ? reject(error) : resolveClose()));
  }
}
