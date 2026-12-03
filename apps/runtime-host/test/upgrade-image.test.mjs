import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { IMAGE_COMPONENTS, createImageTransaction, imageFile, imagePin, parseImagePlan } from "../src/upgrade-image.mjs";

async function fixture(operation) {
  const root = await mkdtemp(join(tmpdir(), "scr-three-image-"));
  try {
    const installRoot = join(root, "install"), stateDirectory = join(root, "state"), profile = join(root, "profile");
    await Promise.all([installRoot, stateDirectory, profile].map(path => mkdir(path)));
    const images = {};
    for (const role of ["original", "candidate", "rollback"]) {
      const directory = role === "original" ? installRoot : join(stateDirectory, role);
      await mkdir(directory, { recursive: true });
      const paths = [...IMAGE_COMPONENTS, ...(role === "candidate" ? ["native/bin/SovereignElevationBroker.exe"] : [])];
      const files = [];
      for (const path of paths) {
        const target = join(directory, path); await mkdir(dirname(target), { recursive: true });
        await writeFile(target, role + ":" + path);
        files.push({ path, ...await imageFile(target) });
      }
      images[role] = { releaseId: role, files };
    }
    const plan = parseImagePlan({ schemaVersion: "scr.fixed-maintenance-image/v2", transactionId: randomUUID(), ...images });
    const database = join(profile, "tasks.sqlite"); await writeFile(database, "migrated database; user history stays here");
    const events = [];
    const make = record => createImageTransaction({ installRoot, stateDirectory, plan,
      atomicReplace: async (target, staged, backup) => { await copyFile(target, backup); await unlink(target); await rename(staged, target); },
      moveFile: rename, record: record ?? (async (name, data) => { events.push({ name, data }); }) });
    await operation({ root, installRoot, stateDirectory, plan, database, events, make });
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
}

for (const interrupted of [false, true]) {
  test("three pinned images recover the compatible bytes and preserve the migrated database" + (interrupted ? " after a partial switch" : ""), async () => {
    await fixture(async ({ installRoot, stateDirectory, plan, database, make }) => {
      let replaced = 0;
      const image = make(async name => { if (interrupted && name === "replaced" && ++replaced === 1) throw new Error("fixture interruption"); });
      await image.prepare();
      assert.deepEqual(await image.verifyOriginal(), imagePin(plan.original));
      if (interrupted) await assert.rejects(image.switchImage(), /fixture interruption/); else await image.switchImage();
      assert.deepEqual(await image.restoreImage(), imagePin(plan.rollback));
      assert.equal(await readFile(join(installRoot, "runtime-host.cjs"), "utf8"), "rollback:runtime-host.cjs");
      assert.equal(await readFile(join(stateDirectory, "backup", "runtime-host.cjs"), "utf8"), "original:runtime-host.cjs");
      assert.equal(await imageFile(join(installRoot, "native/bin/SovereignElevationBroker.exe")), null);
      assert.equal(await readFile(database, "utf8"), "migrated database; user history stays here");
      await assert.rejects(image.verifyOriginal(), { code: "IMAGE_VERIFICATION_MISMATCH" });
    });
  });
}

test("missing compatibility bytes fail before staging and unknown installed bytes block every recovery write", async () => {
  await fixture(async ({ installRoot, stateDirectory, plan, database, make }) => {
    const recoveryHost = join(stateDirectory, "rollback", "runtime-host.cjs"), bytes = await readFile(recoveryHost);
    await unlink(recoveryHost);
    await assert.rejects(make().prepare(), { code: "IMAGE_VERIFICATION_MISMATCH" });
    assert.deepEqual(await make().verifyOriginal(), imagePin(plan.original));
    await writeFile(recoveryHost, bytes);
    const image = make(); await image.prepare(); await image.switchImage();
    await writeFile(join(installRoot, "runtime-host.cjs"), "unrelated user edit");
    await assert.rejects(image.restoreImage(), { code: "UNKNOWN_INSTALLED_COMPONENT" });
    assert.equal(await readFile(join(installRoot, "sovereign-desktop-tauri.exe"), "utf8"), "candidate:sovereign-desktop-tauri.exe");
    assert.equal(await readFile(database, "utf8"), "migrated database; user history stays here");
    const legacy = { schemaVersion: "scr.fixed-maintenance-image/v1", transactionId: plan.transactionId,
      candidate: plan.candidate, rollback: plan.original };
    assert.equal(parseImagePlan(legacy).schemaVersion, "scr.fixed-maintenance-image/v1");
    assert.throws(() => createImageTransaction({ installRoot, stateDirectory, plan: legacy }), { code: "LEGACY_TRANSACTION_READ_ONLY" });
  });
});

test("a never-started candidate can restore every exact original component after a partial file switch", async () => {
  await fixture(async ({ installRoot, stateDirectory, plan, database, make }) => {
    let replaced = 0;
    const image = make(async name => { if (name === "replaced" && ++replaced === 2) throw new Error("partial switch before candidate launch"); });
    await image.prepare();
    await assert.rejects(image.switchImage(), /partial switch before candidate launch/);
    assert.deepEqual(await image.restoreOriginal(), imagePin(plan.original));
    for (const file of plan.original.files) assert.deepEqual(await imageFile(join(installRoot,file.path)), { sha256:file.sha256, bytes:file.bytes });
    assert.equal(await imageFile(join(installRoot,"native/bin/SovereignElevationBroker.exe")),null);
    assert.equal(await readFile(database,"utf8"),"migrated database; user history stays here");
    assert.equal(await readFile(join(stateDirectory,"backup","runtime-host.cjs"),"utf8"),"original:runtime-host.cjs");
    assert.deepEqual(await image.restoreOriginal(),imagePin(plan.original));
  });
});
