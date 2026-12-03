import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { expect, it } from "vitest";
import { createBuiltinTools } from "@sovereign/toolkit";
import { TaskRegistry } from "../../../packages/control-plane/src/task-registry.js";
import { createTaskGatewayToolDefinitions } from "../../../packages/control-plane/src/task-gateway-integration.js";
import { applyControllerToolDefinitionsUpdate } from "../../../packages/control-plane/src/controller-tool-update.js";
import { startGatewayRuntime } from "@sovereign/gateway/runtime";

it.runIf(process.platform === "win32")("updates live handlers while the same authenticated session and process owner keep working", async () => {
  const root = await mkdtemp(join(tmpdir(), "scr-tool-update-"));
  const registry = new TaskRegistry({ databasePath: join(root, "tasks.sqlite") });
  const token = randomBytes(32).toString("base64url");
  const runtime = await startGatewayRuntime({
    bearerToken: token, principalId: "update-owner", workspaceRoot: root, port: 0,
    auditPath: join(root, "audit.sqlite"), externalPermissionProfile: "bypass",
    runCompletionNotificationsEnabled: false, watchToolPacks: false,
    additionalToolDefinitionsFactory: ({ workspaceId, workspaceRoot }) => createTaskGatewayToolDefinitions(registry, workspaceRoot, workspaceId),
  });
  const client = new Client({ name: "same-session-update", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL(runtime.endpoint), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const call = async (name: string, input = {}) => {
    const reply = await client.callTool({ name, arguments: input });
    const { result } = reply.structuredContent as { result: Record<string, any> };
    expect(reply.isError, JSON.stringify(result)).not.toBe(true);
    return result;
  };
  let release!: () => void;
  const staged = new Promise<void>((resolve) => { release = resolve; });
  let started!: () => void;
  const preparing = new Promise<void>((resolve) => { started = resolve; });
  try {
    await writeFile(join(root, "input.txt"), "real file content");
    await client.connect(transport as unknown as Transport);
    const sessionId = transport.sessionId;
    const task = await call("tasks.create", { title: "Keep current work", agentId: "same-owner", agentName: "Owner", status: "running" });
    expect((await call("files.read", { path: "input.txt" })).content).toBe("real file content");
    const run = await call("terminal.start", {
      command: "while (-not (Test-Path finish)) { Start-Sleep -Milliseconds 30 }; Add-Content completed.txt completed; Write-Output finished-once",
      timeoutMs: 15_000,
    });
    const owners = runtime.listOwnedProcesses();
    expect(owners.some((owner) => owner.role === "managed-run")).toBe(true);
    expect(() => runtime.assertCutoverReady()).toThrow(/still owns background runs/u);
    const manifestBefore = runtime.manifest.digest;
    const updating = runtime.updateToolDefinitions(async ({ adapter }) => {
      started();
      await staged;
      return createBuiltinTools(adapter).map((definition) => definition.spec.name === "files.read" ? {
        ...definition, spec: { ...definition.spec, version: "1.0.1" },
        execute: async (context, input) => ({ ...await definition.execute(context, input) as object, updatedImplementation: true }),
      } : definition);
    });
    await preparing;
    expect((await call("files.read", { path: "input.txt" })).updatedImplementation).toBeUndefined();
    expect((await call("tasks.heartbeat", { taskId: task.id, agentId: "same-owner" })).task.id).toBe(task.id);
    expect((await call("runs.get", { runId: run.id })).state).toBe("running");
    expect(runtime.listOwnedProcesses()).toEqual(owners);
    release();
    await updating;
    expect(runtime.manifest.digest).not.toBe(manifestBefore);
    expect((await call("files.read", { path: "input.txt" }))).toMatchObject({ content: "real file content", updatedImplementation: true });
    expect(transport.sessionId).toBe(sessionId);
    expect(runtime.sessionCount()).toBe(1);
    expect(runtime.listOwnedProcesses()).toEqual(owners);
    await expect(runtime.updateToolDefinitions(({ definitions }) => [definitions[0]!, definitions[0]!])).rejects.toThrow(/Duplicate/);
    expect((await call("files.read", { path: "input.txt" })).updatedImplementation).toBe(true);
    // Config reload must keep the replacement sources, including after a pack is disabled.
    await runtime.configureToolPacks([]);
    expect((await call("files.read", { path: "input.txt" })).updatedImplementation).toBe(true);
    const digest = runtime.manifest.digest;
    await runtime.updateToolDefinitions(({ definitions }) => definitions.filter(({ spec }) => spec.name === "files.read").map((definition) => ({
      ...definition, execute: async (context, input) => ({ ...await definition.execute(context, input) as object, implementationOnly: true }),
    })));
    expect(runtime.manifest.digest).toBe(digest);
    expect((await call("files.read", { path: "input.txt" })).implementationOnly).toBe(true);
    await call("tasks.heartbeat", { taskId: task.id, agentId: "same-owner" });
    const waiting = call("runs.wait", { runId: run.id, waitMs: 10_000 });
    await writeFile(join(root, "finish"), "finish");
    let completed = await waiting;
    while (completed.state === "running") completed = await call("runs.wait", { runId: run.id, waitMs: 10_000 });
    expect(completed).toMatchObject({ state: "succeeded", cancelRequested: false, exitCode: 0 });
    expect(completed.stdout).toContain("finished-once");
    expect(() => runtime.assertCutoverReady()).not.toThrow();
    expect((await readFile(join(root, "completed.txt"), "utf8")).trim()).toBe("completed");
    expect(transport.sessionId).toBe(sessionId);
    const unauthorized = await fetch(runtime.endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(unauthorized.status).toBe(401);
    runtime.setExternalPermissionProfile("observe");
    const denied = await client.callTool({ name: "files.create", arguments: { path: "denied.txt", content: "denied" } });
    expect(denied.isError).toBe(true);
    const escaped = await client.callTool({ name: "files.read", arguments: { path: "../outside.txt" } });
    expect(escaped.isError).toBe(true);
  } finally {
    release();
    await client.close();
    await runtime.stop();
    registry.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it("keeps every live workspace on the old handlers until all candidate preparations succeed", async () => {
  const root = await mkdtemp(join(tmpdir(), "scr-multi-tool-update-"));
  const a = join(root, "a"), b = join(root, "b");
  await Promise.all([mkdir(a), mkdir(b)]);
  await Promise.all([writeFile(join(a, "input.txt"), "A"), writeFile(join(b, "input.txt"), "B")]);
  const registry = new TaskRegistry({ databasePath: join(root, "tasks.sqlite") });
  const token = randomBytes(32).toString("base64url");
  const runtime = await startGatewayRuntime({
    bearerToken: token, workspaceRoot: a, port: 0, auditPath: join(root, "audit.sqlite"), watchToolPacks: false,
  });
  const client = new Client({ name: "all-workspace-update", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL(runtime.endpoint), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  let release!: () => void, entered!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const preparingB = new Promise<void>((resolve) => { entered = resolve; });
  let rejected: Promise<unknown> | undefined;
  const externalRead = async () => {
    const reply = await client.callTool({ name: "files.read", arguments: { path: "input.txt" } });
    expect(reply.isError).not.toBe(true);
    return (reply.structuredContent as { result: { content: string; candidate?: string } }).result;
  };
  try {
    await runtime.registerWorkspace({ id: "second", root: b });
    runtime.selectWorkspace("second");
    await client.connect(transport as unknown as Transport);
    const sessionId = transport.sessionId, digest = runtime.manifest.digest;
    rejected = applyControllerToolDefinitionsUpdate(runtime, registry, async ({ workspaceId, definitions }) => {
      if (workspaceId === "second") { entered(); await blocked; throw new Error("second workspace rejected"); }
      return definitions.filter(({ spec }) => spec.name === "files.read").map((definition) => ({
        ...definition, execute: async (context, input) => ({ ...await definition.execute(context, input) as object, candidate: "rejected" }),
      }));
    }).catch((error: unknown) => error);
    await preparingB;
    // An authenticated ordinary call must not observe A's uncommitted handler.
    expect(await externalRead()).toEqual(expect.objectContaining({ content: "A" }));
    expect((await externalRead()).candidate).toBeUndefined();
    release();
    expect(await rejected).toMatchObject({ message: "second workspace rejected" });
    expect((await externalRead()).candidate).toBeUndefined();
    expect(runtime.manifest.digest).toBe(digest);
    await applyControllerToolDefinitionsUpdate(runtime, registry, ({ definitions }) => definitions.filter(({ spec }) => spec.name === "files.read").map((definition) => ({
      ...definition, execute: async (context, input) => ({ ...await definition.execute(context, input) as object, candidate: "accepted" }),
    })));
    expect(await externalRead()).toMatchObject({ content: "A", candidate: "accepted" });
    expect(await runtime.invokeTool("files.read", { path: "input.txt" }, "second")).toMatchObject({ content: "B", candidate: "accepted" });
    const later = join(root, "later");
    await mkdir(later); await writeFile(join(later, "input.txt"), "later");
    await runtime.registerWorkspace({ id: "later", root: later });
    expect(await runtime.invokeTool("files.read", { path: "input.txt" }, "later")).toMatchObject({ content: "later", candidate: "accepted" });
    expect(transport.sessionId).toBe(sessionId);
  } finally {
    release();
    await rejected;
    await client.close(); await runtime.stop(); registry.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
