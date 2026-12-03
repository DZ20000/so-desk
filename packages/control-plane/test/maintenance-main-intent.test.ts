import { randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { maintenanceMainExternalTrafficAllowed, readMaintenanceMainIntent, writeMaintenanceMainIntent } from "../src/maintenance-main-intent.js";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "scr-maintenance-intent-")); roots.push(root);
  const transactionId = randomUUID(), stateDirectory = join(root, "maintenance", "transactions", transactionId);
  await mkdir(stateDirectory, { recursive: true });
  const base = { schemaVersion: "scr.maintenance-owner/v1", transactionId, stateDirectory, manifestSha256: "a".repeat(64),
    generation: 1, expiresAt: new Date(Date.now() + 60_000).toISOString() };
  async function owner(owner: "maintenance" | "released", generation = 1) {
    const temporary = join(root, "maintenance", randomUUID() + ".tmp");
    await writeFile(temporary, JSON.stringify({ ...base, owner, generation }), { flag: "wx" });
    await rename(temporary, join(root, "maintenance", "active.json"));
  }
  return { root, owner, path: join(stateDirectory, "main-intent.json") };
}
describe("transaction-scoped operator connection intent", () => {
  it("keeps ordinary stop separate from persistent auto-start policy", async () => {
    const f = await fixture();
    expect(await writeMaintenanceMainIntent(f.root, "stopped")).toBe(true);
    expect((await readMaintenanceMainIntent(f.root)).kind).toBe("none");
    await f.owner("released");
    expect(await writeMaintenanceMainIntent(f.root, "stopped")).toBe(true);
    await expect(readFile(f.path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await maintenanceMainExternalTrafficAllowed(f.root)).toBe(true);
  });
  it("keeps an explicit maintenance stop through release and a fresh reader until explicit start", async () => {
    const f = await fixture(); await f.owner("maintenance");
    expect(await writeMaintenanceMainIntent(f.root, "stopped")).toBe(true);
    const value = JSON.parse(await readFile(f.path, "utf8"));
    expect(Object.keys(value).sort()).toEqual(["schemaVersion", "transactionId", "generation", "manifestSha256", "connectionIntent", "tunnelIntent", "updatedAt"].sort());
    await f.owner("released");
    expect((await readMaintenanceMainIntent(f.root)).kind).toBe("stopped");
    expect(await maintenanceMainExternalTrafficAllowed(f.root)).toBe(false);
    expect(await writeMaintenanceMainIntent(f.root, "resume")).toBe(true);
    expect(await maintenanceMainExternalTrafficAllowed(f.root)).toBe(true);
  });
  it("can preserve a stop made while the held transaction is completing restoration", async () => {
    const f = await fixture(); await f.owner("released");
    expect(await writeMaintenanceMainIntent(f.root, "stopped", true)).toBe(true);
    expect(await maintenanceMainExternalTrafficAllowed(f.root)).toBe(false);
  });
  it("does not carry an old generation's stop into a different transaction scope", async () => {
    const f = await fixture(); await f.owner("maintenance");
    await writeMaintenanceMainIntent(f.root, "stopped");
    await f.owner("released", 2);
    expect((await readMaintenanceMainIntent(f.root)).kind).toBe("none");
    expect(await maintenanceMainExternalTrafficAllowed(f.root)).toBe(true);
  });
  it.each(["{", "x".repeat(4097)])("fails closed on damaged or oversized intent", async (contents) => {
    const f = await fixture(); await f.owner("released");
    await writeFile(f.path, contents, { flag: "wx" });
    expect((await readMaintenanceMainIntent(f.root)).kind).toBe("invalid");
    expect(await maintenanceMainExternalTrafficAllowed(f.root)).toBe(false);
    expect(await writeMaintenanceMainIntent(f.root, "resume")).toBe(false);
    expect(await readFile(f.path, "utf8")).toBe(contents);
  });
  it("rejects a hardlinked intent without replacing either name", async () => {
    const f = await fixture(); await f.owner("maintenance"); await writeMaintenanceMainIntent(f.root, "stopped");
    const original = await readFile(f.path, "utf8"), other = f.path + ".linked"; await link(f.path, other);
    expect((await readMaintenanceMainIntent(f.root)).kind).toBe("invalid");
    expect(await writeMaintenanceMainIntent(f.root, "resume")).toBe(false);
    expect(await readFile(other, "utf8")).toBe(original);
  });
});

describe("intent protocol compatibility", () => {
  it.each(["resume", "stopped"] as const)("reads legacy v1 %s without inventing a tunnel start", async connectionIntent => {
    const f = await fixture(); await f.owner("maintenance"); await writeMaintenanceMainIntent(f.root, connectionIntent);
    const value = JSON.parse(await readFile(f.path, "utf8"));
    value.schemaVersion = "scr.maintenance-main-intent/v1"; delete value.tunnelIntent;
    await writeFile(f.path, JSON.stringify(value));
    expect(await readMaintenanceMainIntent(f.root)).toMatchObject({ kind: connectionIntent, tunnelIntent: connectionIntent === "stopped" ? false : null });
    await writeMaintenanceMainIntent(f.root, "resume");
    expect((await readMaintenanceMainIntent(f.root)).tunnelIntent).toBe(connectionIntent === "stopped" ? false : null);
  });
  it("rejects a noncanonical calendar date before accepting an intent", async () => {
    const f = await fixture(); await f.owner("maintenance"); await writeMaintenanceMainIntent(f.root, "stopped");
    const value = JSON.parse(await readFile(f.path, "utf8")); value.updatedAt = "2026-02-30T12:00:00.000Z";
    await writeFile(f.path, JSON.stringify(value));
    expect((await readMaintenanceMainIntent(f.root)).kind).toBe("invalid");
  });
});
