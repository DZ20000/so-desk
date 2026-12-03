import assert from "node:assert/strict";
import { afterEach, test } from "vitest";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maintenanceExternalTrafficAllowed, parseMaintenanceOwner, readMaintenanceOwner } from "../src/maintenance-owner.js";

const roots: string[] = [];
afterEach(async () => { for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "scr-maintenance-owner-test-")); roots.push(root);
  const transactionId = "d2222222-3333-4444-8555-666666666666";
  const stateDirectory = join(root, "maintenance", "transactions", transactionId);
  await mkdir(stateDirectory, { recursive: true });
  const owner = { schemaVersion: "scr.maintenance-owner/v1", transactionId, manifestSha256: "a".repeat(64),
    stateDirectory, expiresAt: new Date(Date.now() + 60_000).toISOString(), generation: 1, owner: "maintenance" };
  const path = join(root, "maintenance", "active.json");
  return { root, stateDirectory, owner, path };
}
test("missing ownership permits ordinary startup without creating state", async () => {
  const root = await mkdtemp(join(tmpdir(), "scr-maintenance-owner-test-")); roots.push(root);
  const result = await readMaintenanceOwner(root);
  assert.deepEqual(result, { kind: "missing" }); assert.equal(maintenanceExternalTrafficAllowed(result), true);
});
test("held ownership suppresses external connection even after authorization expires", async () => {
  const f = await fixture(); f.owner.expiresAt = "2020-01-01T00:00:00.000Z";
  await writeFile(f.path, JSON.stringify(f.owner), { flag: "wx" });
  const result = await readMaintenanceOwner(f.root);
  assert.equal(result.kind, "held"); assert.equal(maintenanceExternalTrafficAllowed(result), false);
  if (result.kind === "held") assert.equal(result.expired, true);
});
test("only an exact released marker allows the main runtime to reclaim its connector", async () => {
  const f = await fixture(); f.owner.owner = "released";
  await writeFile(f.path, JSON.stringify(f.owner), { flag: "wx" });
  const result = await readMaintenanceOwner(f.root);
  assert.equal(result.kind, "released"); assert.equal(maintenanceExternalTrafficAllowed(result), true);
});
test("malformed or unknown-owner markers fail closed", async () => {
  const f = await fixture();
  for (const value of ["{", JSON.stringify({ ...f.owner, owner: "expired" }), JSON.stringify({ ...f.owner, command: "anything" })]) {
    await writeFile(f.path, value);
    const result = await readMaintenanceOwner(f.root);
    assert.equal(result.kind, "invalid"); assert.equal(maintenanceExternalTrafficAllowed(result), false);
  }
});
test("a marker cannot name another transaction directory or a path outside the profile", async () => {
  const f = await fixture();
  assert.equal(parseMaintenanceOwner({ ...f.owner, stateDirectory: f.root }, f.root), null);
  assert.equal(parseMaintenanceOwner({ ...f.owner, transactionId: "d3333333-3333-4444-8555-666666666666" }, f.root), null);
  assert.equal(parseMaintenanceOwner({ ...f.owner, generation: 0 }, f.root), null);
});
test("hard-linked marker bytes are not accepted as authority to resume", async () => {
  const f = await fixture(); await writeFile(f.path, JSON.stringify({ ...f.owner, owner: "released" }));
  await link(f.path, join(f.stateDirectory, "alias.json"));
  const result = await readMaintenanceOwner(f.root);
  assert.equal(result.kind, "invalid"); assert.equal(maintenanceExternalTrafficAllowed(result), false);
});
test("a junction or symlink cannot replace the transaction directory", async () => {
  const f = await fixture(), target = join(f.root, "elsewhere");
  await mkdir(target); await rm(f.stateDirectory, { recursive: true });
  await symlink(target, f.stateDirectory, process.platform === "win32" ? "junction" : "dir");
  await writeFile(f.path, JSON.stringify({ ...f.owner, owner: "released" }));
  const result = await readMaintenanceOwner(f.root);
  assert.equal(result.kind, "invalid"); assert.equal(maintenanceExternalTrafficAllowed(result), false);
});
