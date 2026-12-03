import { randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readMaintenanceMainHandoff, writeMaintenanceMainHandoff } from "../src/maintenance-main-handoff.js";
import type { MaintenanceOwner } from "../src/maintenance-owner.js";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "scr-maintenance-handoff-")); roots.push(root);
  const transactionId = randomUUID(), stateDirectory = join(root, "maintenance", "transactions", transactionId);
  await mkdir(stateDirectory, { recursive: true });
  const expected: MaintenanceOwner = { schemaVersion: "scr.maintenance-owner/v1", transactionId, stateDirectory,
    manifestSha256: "a".repeat(64), generation: 1, expiresAt: new Date(Date.now() + 60_000).toISOString(), owner: "maintenance" };
  async function owner(value = expected) {
    const temporary = join(root, "maintenance", randomUUID() + ".tmp");
    await writeFile(temporary, JSON.stringify(value), { flag: "wx" });
    await rename(temporary, join(root, "maintenance", "active.json"));
  }
  await owner();
  return { root, owner, expected, path: join(stateDirectory, "main-handoff.json") };
}
describe("fixed original connection handoff", () => {
  it("publishes one exact owned handoff and preserves settings bytes", async () => {
    const f = await fixture(), settings = '{"autoStart":false,"secureTunnelAutoStart":false}\n';
    await writeFile(join(f.root, "settings.json"), settings);
    expect((await readMaintenanceMainHandoff(f.root)).kind).toBe("none");
    expect(await writeMaintenanceMainHandoff(f.root, f.expected, true)).toBe(true);
    expect(await readMaintenanceMainHandoff(f.root)).toMatchObject({ kind: "captured", resumeTunnel: true });
    expect(await readFile(join(f.root, "settings.json"), "utf8")).toBe(settings);
    const bytes = await readFile(f.path, "utf8");
    expect(await writeMaintenanceMainHandoff(f.root, f.expected, true)).toBe(true);
    expect(await writeMaintenanceMainHandoff(f.root, f.expected, false)).toBe(false);
    expect(await readFile(f.path, "utf8")).toBe(bytes);
  });
  it("cannot publish without its held owner or after release", async () => {
    const f = await fixture();
    expect(await writeMaintenanceMainHandoff(f.root, { ...f.expected, generation: 2 }, true)).toBe(false);
    await f.owner({ ...f.expected, owner: "released" });
    expect(await writeMaintenanceMainHandoff(f.root, f.expected, true)).toBe(false);
    await expect(readFile(f.path)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it.each(["transactionId", "generation", "manifestSha256"])("rejects a foreign %s handoff", async key => {
    const f = await fixture();
    await writeMaintenanceMainHandoff(f.root, f.expected, true);
    const value = JSON.parse(await readFile(f.path, "utf8"));
    value[key] = key === "generation" ? 2 : key === "transactionId" ? randomUUID() : "b".repeat(64);
    await writeFile(f.path, JSON.stringify(value));
    expect((await readMaintenanceMainHandoff(f.root)).kind).toBe("invalid");
    expect(await writeMaintenanceMainHandoff(f.root, f.expected, true)).toBe(false);
  });
  it.each(["{}", "{", "x".repeat(4097)])("rejects malformed or oversized prior evidence", async value => {
    const f = await fixture(); await writeFile(f.path, value, { flag: "wx" });
    expect((await readMaintenanceMainHandoff(f.root)).kind).toBe("invalid");
    expect(await writeMaintenanceMainHandoff(f.root, f.expected, true)).toBe(false);
    expect(await readFile(f.path, "utf8")).toBe(value);
  });
  it("rejects a hardlink without replacing the linked content", async () => {
    const f = await fixture(); await writeMaintenanceMainHandoff(f.root, f.expected, true);
    const value = await readFile(f.path, "utf8");
    await link(f.path, f.path + ".link");
    expect((await readMaintenanceMainHandoff(f.root)).kind).toBe("invalid");
    expect(await writeMaintenanceMainHandoff(f.root, f.expected, false)).toBe(false);
    expect(await readFile(f.path + ".link", "utf8")).toBe(value);
  });
});
