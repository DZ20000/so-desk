import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  MAINTENANCE_RESOURCES, assertMaintenanceOwnerSource, verifyMaintenanceResources,
} from "./maintenance-resources.mjs";
import { verifyPortablePackage } from "./release-metadata.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");

async function fixture(t, maintenance = true) {
  const root = await mkdtemp(join(tmpdir(), "scr-maintenance-package-"));
  t.after(async () => await rm(root, { recursive: true, force: true }));
  const components = [];
  async function add(path, content) {
    const bytes = Buffer.from(content);
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), bytes);
    const descriptor = { path, bytes: bytes.length, sha256: hash(bytes) };
    const previous = components.findIndex((component) => component.path === path);
    if (previous >= 0) components[previous] = descriptor;
    else components.push(descriptor);
    return descriptor;
  }
  await add("SovereignCodeRuntime.exe", "fixture shell");
  await add("renderer-trusted-keys.json", '{"schemaVersion":"scr.renderer-trusted-keys/v1","keys":[]}');
  const runtime = { schemaVersion: "scr.runtime-resources/v1" };
  if (maintenance) {
    runtime.maintenance = {};
    for (const resource of MAINTENANCE_RESOURCES) {
      const descriptor = await add(resource.path, "fixture bytes for " + resource.key);
      runtime.maintenance[resource.key] = { path: resource.path, sha256: descriptor.sha256 };
    }
    await add("runtime-manifest.json", JSON.stringify(runtime));
  }
  const manifest = {
    schemaVersion: "scr.portable-package/v2", source: { commit: "a".repeat(40), dirty: false },
    product: { version: "0.1.8" }, executable: components[0],
    components, totalBytes: components.reduce((total, component) => total + component.bytes, 0),
    runtime: structuredClone(runtime),
  };
  return { root, runtime, manifest, add };
}

test("a legacy package with no maintenance metadata or files remains valid", async (t) => {
  const value = await fixture(t, false);
  assert.deepEqual(await verifyMaintenanceResources(value.root, value.runtime),
    { enabled: false, passed: true, componentChecks: [], problems: [] });
  assert.equal((await verifyPortablePackage(value.root, value.manifest)).passed, true);
});

test("all five maintenance resources are verified for installed and portable layouts", async (t) => {
  const value = await fixture(t);
  const installed = await verifyMaintenanceResources(value.root, value.runtime);
  assert.equal(installed.passed, true);
  assert.equal(installed.componentChecks.length, 5);
  const portable = await verifyPortablePackage(value.root, value.manifest);
  assert.equal(portable.passed, true, portable.problems.join("; "));
  assert.equal(portable.maintenance.componentChecks.length, 5);
});

for (const resource of MAINTENANCE_RESOURCES) {
  test("rejects a missing maintenance file: " + resource.key, async (t) => {
    const value = await fixture(t);
    await rm(join(value.root, resource.path));
    const result = await verifyMaintenanceResources(value.root, value.runtime);
    assert.equal(result.passed, false);
    assert.ok(result.componentChecks.some((entry) => entry.path === resource.path && !entry.matched));
  });

  test("rejects a missing maintenance descriptor: " + resource.key, async (t) => {
    const value = await fixture(t);
    delete value.runtime.maintenance[resource.key];
    assert.equal((await verifyMaintenanceResources(value.root, value.runtime)).passed, false);
  });
}

test("an unlisted maintenance file cannot turn a partial package into a legacy package", async (t) => {
  const value = await fixture(t, false);
  await writeFile(join(value.root, "maintenance-owner.mjs"), "orphan owner");
  const result = await verifyPortablePackage(value.root, value.manifest);
  assert.equal(result.passed, false);
  assert.equal(result.maintenance.enabled, true);
});

test("on-disk maintenance metadata cannot be hidden by a legacy portable manifest", async (t) => {
  const value = await fixture(t);
  for (const resource of MAINTENANCE_RESOURCES) await rm(join(value.root, resource.path));
  value.manifest.runtime = { schemaVersion: "scr.runtime-resources/v1" };
  value.manifest.components = value.manifest.components.filter((component) =>
    !MAINTENANCE_RESOURCES.some((resource) => component.path === resource.path));
  value.manifest.totalBytes = value.manifest.components.reduce((total, component) => total + component.bytes, 0);
  const result = await verifyPortablePackage(value.root, value.manifest);
  assert.equal(result.passed, false);
  assert.equal(result.maintenance.enabled, true);
});

test("a declared maintenance field triggers complete validation even when every file is absent", async (t) => {
  const value = await fixture(t, false);
  value.runtime.maintenance = null;
  const result = await verifyMaintenanceResources(value.root, value.runtime);
  assert.equal(result.enabled, true);
  assert.equal(result.passed, false);
});

test("a declared but missing new component also triggers complete validation", async (t) => {
  const value = await fixture(t, false);
  const result = await verifyMaintenanceResources(value.root, value.runtime, {
    components: [{ path: "upgrade-worker.cjs", bytes: 1, sha256: "b".repeat(64) }],
  });
  assert.equal(result.enabled, true);
  assert.equal(result.passed, false);
});

test("rejects changed worker bytes even with a valid manifest structure", async (t) => {
  const value = await fixture(t);
  await writeFile(join(value.root, "upgrade-worker.cjs"), "changed worker");
  const result = await verifyMaintenanceResources(value.root, value.runtime);
  assert.equal(result.passed, false);
  assert.ok(result.problems.some((problem) => problem.includes("does not match runtime-manifest")));
});

test("rejects an external hard link instead of blessing its matching bytes", async (t) => {
  const value = await fixture(t);
  await link(join(value.root, "maintenance-task-action.ps1"), join(value.root, "shared-script.ps1"));
  const result = await verifyMaintenanceResources(value.root, value.runtime);
  assert.equal(result.passed, false);
  assert.ok(result.problems.some((problem) => problem.includes("one contained direct regular file")));
});

test("rejects duplicate case aliases in portable maintenance components", async (t) => {
  const value = await fixture(t);
  const owner = value.manifest.components.find((component) => component.path === "maintenance-owner.mjs");
  value.manifest.components.push({ ...owner, path: "Maintenance-Owner.mjs" });
  const result = await verifyMaintenanceResources(value.root, value.runtime, { components: value.manifest.components });
  assert.equal(result.passed, false);
  assert.ok(result.problems.some((problem) => problem.includes("duplicated or inconsistent")));
});

test("rejects a descriptor that points outside its fixed package path", async (t) => {
  const value = await fixture(t);
  value.runtime.maintenance.worker.path = "../upgrade-worker.cjs";
  const result = await verifyMaintenanceResources(value.root, value.runtime);
  assert.equal(result.passed, false);
  assert.ok(result.problems.some((problem) => problem.includes("descriptor is missing or invalid")));
});

test("rejects conflicting embedded and on-disk maintenance manifests", async (t) => {
  const value = await fixture(t);
  value.runtime.maintenance.worker.sha256 = "c".repeat(64);
  await value.add("runtime-manifest.json", JSON.stringify(value.runtime));
  value.manifest.totalBytes = value.manifest.components.reduce((total, component) => total + component.bytes, 0);
  const result = await verifyPortablePackage(value.root, value.manifest);
  assert.equal(result.passed, false);
  assert.ok(result.problems.some((problem) => problem.includes("differs between portable and runtime")));
});

test("requires the runtime manifest itself in a maintenance portable inventory", async (t) => {
  const value = await fixture(t);
  value.manifest.components = value.manifest.components.filter((component) => component.path !== "runtime-manifest.json");
  value.manifest.totalBytes = value.manifest.components.reduce((total, component) => total + component.bytes, 0);
  const result = await verifyPortablePackage(value.root, value.manifest);
  assert.equal(result.passed, false);
  assert.ok(result.problems.some((problem) => problem.includes("require one runtime-manifest")));
});

test("the staged owner must equal the same TypeScript source after Node type stripping", async () => {
  const actualSource = await readFile(new URL("../../../packages/control-plane/src/maintenance-owner.ts", import.meta.url), "utf8");
  const bytes = await readFile(new URL("../maintenance-owner.mjs", import.meta.url));
  assert.doesNotThrow(() => assertMaintenanceOwnerSource(actualSource, bytes));
  assert.throws(() => assertMaintenanceOwnerSource(actualSource, Buffer.concat([bytes, Buffer.from("\n")])), /does not match/);
});
