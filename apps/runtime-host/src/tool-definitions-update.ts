import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join } from "node:path";
import { compileFunction } from "node:vm";
import type { ControllerToolDefinitionsUpdate } from "@sovereign/control-plane";

// Must be the exact first bytes, covered by the native verified component SHA.
export const TOOL_DEFINITIONS_BUNDLE_MARKER = "// scr.runtime-tool-definitions/v1\n";

export async function loadVerifiedToolDefinitions(input: {
  readonly slotRoot: string;
  readonly sha256: string;
}): Promise<ControllerToolDefinitionsUpdate> {
  if (!isAbsolute(input.slotRoot) || !/^[a-f0-9]{64}$/u.test(input.sha256)) {
    throw new Error("Invalid verified tool-definition slot identity.");
  }
  const filename = join(input.slotRoot, "runtime-host.cjs");
  const metadata = await lstat(filename);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 256 * 1024 * 1024) {
    throw new Error("Tool-definition candidate must be a direct regular signed bundle.");
  }
  const bytes = await readFile(filename);
  if (createHash("sha256").update(bytes).digest("hex") !== input.sha256) {
    throw new Error("Tool-definition candidate digest changed after native verification.");
  }
  if (!bytes.subarray(0, Buffer.byteLength(TOOL_DEFINITIONS_BUNDLE_MARKER)).equals(Buffer.from(TOOL_DEFINITIONS_BUNDLE_MARKER))) {
    throw new Error("Signed candidate does not support tool-definition-only loading.");
  }
  // Evaluate the verified bytes, never re-read a module path after hashing.
  const candidate = { exports: {} as Record<string, unknown> };
  const evaluate = compileFunction(bytes.toString("utf8"), ["exports", "require", "module", "__filename", "__dirname"], { filename });
  evaluate(candidate.exports, createRequire(filename), candidate, filename, dirname(filename));
  const update = candidate.exports.toolDefinitionsUpdate as { protocolVersion?: unknown; prepare?: unknown } | undefined;
  if (update?.protocolVersion !== 1 || typeof update.prepare !== "function") {
    throw new Error("Signed candidate tool-definition protocol is incompatible.");
  }
  return update.prepare as ControllerToolDefinitionsUpdate;
}
