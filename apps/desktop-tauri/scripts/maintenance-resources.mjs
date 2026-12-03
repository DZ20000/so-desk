import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { dirname, resolve } from "node:path";

export const MAINTENANCE_RESOURCES = Object.freeze([
  { key: "host", path: "upgrade-host.cjs", source: "apps/runtime-host/dist/upgrade-host/upgrade-host.cjs" },
  { key: "worker", path: "upgrade-worker.cjs", source: "apps/runtime-host/dist/upgrade-worker/upgrade-worker.cjs" },
  { key: "taskAction", path: "maintenance-task-action.ps1", source: "apps/runtime-host/src/maintenance-task-action.ps1" },
  { key: "taskLauncher", path: "maintenance-task-launcher.cs", source: "apps/runtime-host/src/maintenance-task-launcher.cs" },
  { key: "owner", path: "maintenance-owner.mjs", source: "apps/desktop-tauri/maintenance-owner.mjs" },
].map(Object.freeze));
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const MAX_COMPONENT_BYTES = 64 * 1024 * 1024;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const componentPath = (value) => typeof value === "string" ? value.replaceAll("\\", "/").toLowerCase() : "";

export function maintenanceResourcesDeclared(runtimeManifest, components = []) {
  return (record(runtimeManifest) && Object.hasOwn(runtimeManifest, "maintenance"))
    || components.some((component) => MAINTENANCE_RESOURCES.some(
      (resource) => resource.path === componentPath(component?.path),
    ));
}

export function maintenanceResourceDescriptors(runtimeManifest) {
  if (!record(runtimeManifest) || runtimeManifest.schemaVersion !== "scr.runtime-resources/v1"
    || !record(runtimeManifest.maintenance)) {
    throw new Error("Complete maintenance metadata is required in runtime-manifest.json.");
  }
  return MAINTENANCE_RESOURCES.map((resource) => {
    const descriptor = runtimeManifest.maintenance[resource.key];
    if (!record(descriptor) || descriptor.path !== resource.path
      || !SHA256_PATTERN.test(descriptor.sha256 ?? "")) {
      throw new Error("Maintenance descriptor is missing or invalid: " + resource.key + ".");
    }
    if (Object.hasOwn(descriptor, "retirementProtocol") &&
        (resource.key !== "worker" || descriptor.retirementProtocol !== "scr.native-maintenance-retirement/v1")) {
      throw new Error("Unsupported native maintenance retirement protocol.");
    }
    return { ...resource, sha256: descriptor.sha256, ...(descriptor.retirementProtocol === undefined ? {} : { retirementProtocol: descriptor.retirementProtocol }) };
  });
}

export function assertMaintenanceOwnerSource(typescriptSource, javascriptBytes) {
  const stripped = Buffer.from(stripTypeScriptTypes(typescriptSource, { mode: "strip" }), "utf8");
  if (!stripped.equals(Buffer.from(javascriptBytes))) {
    throw new Error("maintenance-owner.mjs does not match the stripped maintenance-owner.ts source.");
  }
}

function sameFile(left, right) {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size
    && left.nlink === right.nlink && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}

async function directComponent(root, path, includeContent = false) {
  const absolute = resolve(root, path);
  const before = await lstat(absolute);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1
    || before.size === 0 || before.size > MAX_COMPONENT_BYTES
    || dirname(await realpath(absolute)) !== await realpath(root)) {
    throw new Error("Maintenance component is not one contained direct regular file: " + path + ".");
  }
  const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    if (!sameFile(before, opened)) throw new Error("Maintenance component changed before reading: " + path + ".");
    const bytes = await handle.readFile();
    if (bytes.length !== opened.size || !sameFile(opened, await handle.stat())
      || !sameFile(opened, await lstat(absolute))) {
      throw new Error("Maintenance component changed while reading: " + path + ".");
    }
    return { bytes: bytes.length, sha256: digest(bytes), ...(includeContent ? { content: bytes.toString("utf8") } : {}) };
  } finally {
    await handle.close();
  }
}

/** Old packages have no maintenance metadata or files. A partial upgrade never qualifies as legacy. */
export async function verifyMaintenanceResources(root, runtimeManifest, options = {}) {
  const components = Array.isArray(options.components) ? options.components : [];
  const problems = [];
  let enabled = maintenanceResourcesDeclared(runtimeManifest, components);
  for (const resource of MAINTENANCE_RESOURCES) {
    try {
      if (await lstat(resolve(root, resource.path)).catch((error) => {
        if (error?.code === "ENOENT") return null;
        throw error;
      })) enabled = true;
    } catch (error) {
      enabled = true;
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  let runtimeFile = null;
  let installedRuntime = null;
  if (options.components !== undefined) {
    try {
      const exists = await lstat(resolve(root, "runtime-manifest.json")).catch((error) => {
        if (error?.code === "ENOENT") return null;
        throw error;
      });
      if (exists !== null) {
        runtimeFile = await directComponent(root, "runtime-manifest.json", true);
        installedRuntime = JSON.parse(runtimeFile.content);
        if (maintenanceResourcesDeclared(installedRuntime)) enabled = true;
      }
    } catch (error) {
      enabled = true;
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (!enabled) return { enabled: false, passed: true, componentChecks: [], problems };
  let descriptors;
  try {
    descriptors = maintenanceResourceDescriptors(runtimeManifest);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
    return { enabled: true, passed: false, componentChecks: [], problems };
  }
  const componentChecks = [];
  for (const descriptor of descriptors) {
    try {
      if (options.components !== undefined) {
        const entries = components.filter((component) => componentPath(component?.path) === descriptor.path);
        if (entries.length !== 1 || entries[0].path !== descriptor.path
          || entries[0].sha256 !== descriptor.sha256) {
          throw new Error("Maintenance portable component is missing, duplicated or inconsistent: " + descriptor.path + ".");
        }
      }
      const actual = await directComponent(root, descriptor.path);
      const matched = actual.sha256 === descriptor.sha256;
      componentChecks.push({
        role: "maintenance-" + descriptor.key, path: descriptor.path, bytes: actual.bytes,
        expectedSha256: descriptor.sha256, actualSha256: actual.sha256, matched,
      });
      if (!matched) problems.push("Maintenance component does not match runtime-manifest.json: " + descriptor.path + ".");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      componentChecks.push({ role: "maintenance-" + descriptor.key, path: descriptor.path, matched: false, error: message });
      problems.push(message);
    }
  }
  if (options.components !== undefined) {
    try {
      const entry = components.filter((component) => componentPath(component?.path) === "runtime-manifest.json");
      if (entry.length !== 1 || entry[0].path !== "runtime-manifest.json") {
        throw new Error("Maintenance packages require one runtime-manifest.json portable component.");
      }
      if (runtimeFile === null || runtimeFile.sha256 !== entry[0].sha256 || runtimeFile.bytes !== entry[0].bytes) {
        throw new Error("Maintenance runtime-manifest.json does not match its portable component.");
      }
      const installedDescriptors = maintenanceResourceDescriptors(installedRuntime);
      if (installedDescriptors.some((entry, index) => entry.sha256 !== descriptors[index].sha256 || entry.retirementProtocol !== descriptors[index].retirementProtocol)) {
        throw new Error("Maintenance metadata differs between portable and runtime manifests.");
      }
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  return { enabled: true, passed: problems.length === 0, componentChecks, problems };
}
