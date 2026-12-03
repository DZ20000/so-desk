import { describe, expect, it, vi } from "vitest";
import { CAPABILITIES, MemoryAuditStore, PolicyEngine, createPrincipal } from "@sovereign/runtime-core";
import { defineTool, ToolCatalog } from "@sovereign/toolkit";
import { CapabilityDirectory, createCapabilityDirectoryTools } from "../src/capability-directory.js";

function fixture(name: string, overrides: Partial<Parameters<typeof defineTool>[0]> = {}) {
  const execute = vi.fn(() => ({ selected: name }));
  const target = defineTool({
    name, version: "1.0.0", title: "Read-only search", description: "Isolated facade policy fixture.",
    category: name.startsWith("tasks.") ? "tasks" : "conversation",
    requiredCapabilities: ["tasks.read"], sideEffect: "read", destructive: false,
    permissionLevel: "observe", approvalMode: "none", ...overrides,
  }, {}, execute);
  const directory = new CapabilityDirectory({ audit: new MemoryAuditStore() });
  const catalog = new ToolCatalog([target, ...createCapabilityDirectoryTools(directory)], new PolicyEngine(), "fixture");
  directory.bind({
    definitions: () => catalog.definitions, manifest: () => catalog.manifest,
    describeAuthorization: () => null, invoke: (context, tool, input) => catalog.invoke(tool, context, input),
    toolPacks: () => ({
      schemaVersion: "scr.tool-packs/status/v1", configFile: "tool-packs.json", generation: 1,
      enabled: [], available: [], manifestDigest: catalog.manifest.digest,
      toolCount: catalog.definitions.length, lastReloadAt: null, lastError: null,
    }),
  });
  return { execute, run: (capabilities: Parameters<typeof createPrincipal>[1] = CAPABILITIES) =>
    directory.execute({ principal: createPrincipal("owner", capabilities, []) }, name, {}) };
}

describe("exact read-list facade compatibility", () => {
  it.each(["tasks.list", "conversations.list"])("allows %s with its real category through the original policy invocation", async name => {
    const f = fixture(name);
    expect(await f.run()).toMatchObject({
      schemaVersion: "scr.capabilities/execution/v1", targetToolName: name, result: { selected: name },
    });
    expect(f.execute).toHaveBeenCalledOnce();
  });

  it.each(["tasks.list", "conversations.list"])("still requires tasks.read for %s", async name => {
    const f = fixture(name);
    await expect(f.run(["system.read"])).rejects.toMatchObject({ code: "POLICY_DENIED" });
    expect(f.execute).not.toHaveBeenCalled();
  });

  it.each(["tasks.list", "conversations.list"])("rejects a same-named %s definition that is not an approval-free read", async name => {
    for (const overrides of [
      { sideEffect: "write" as const, category: "system" as const },
      { sideEffect: "process" as const, category: "system" as const },
      { approvalMode: "single-use" as const },
      { destructive: true },
      { permissionLevel: "workspace" as const },
    ]) {
      const f = fixture(name, overrides);
      await expect(f.run()).rejects.toMatchObject({ code: "POLICY_DENIED" });
      expect(f.execute).not.toHaveBeenCalled();
    }
  });

  it.each(["tasks.get", "tasks.inbox", "tasks.message.send", "tasks.coordination.send", "conversations.send"])(
    "does not widen the exception to %s", async name => {
      const f = fixture(name);
      await expect(f.run()).rejects.toMatchObject({ code: "POLICY_DENIED" });
      expect(f.execute).not.toHaveBeenCalled();
    },
  );
});
