import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { expect, it } from "vitest";
import type { DesktopTaskDetail, DesktopTaskHeartbeatResult, DesktopTaskInbox, DesktopTaskSummary } from "../../packages/control-plane-contract/src/index.js";
import { startGatewayRuntime } from "../../apps/gateway/src/runtime.js";
import { createTaskGatewaySessionCallbacks, createTaskGatewayToolDefinitions } from "../../packages/control-plane/src/task-gateway-integration.js";
import { createTaskTools } from "../../packages/control-plane/src/task-tools.js";
import { CAPABILITIES, createPrincipal, PolicyEngine } from "../../packages/runtime-core/src/index.js";
import { ToolCatalog } from "../../packages/toolkit/src/index.js";
import { fixture } from "./task-registry-fixture.js";

it("preserves the original execution scope when Task context follows its owner across workspaces", async () => {
  const { registry, databasePath, root, workspace } = await fixture();
  const originalRoot = join(workspace, "docs");
  const displayedRoot = join(root, "real-project");
  await mkdir(originalRoot);
  await mkdir(displayedRoot);
  const catalog = (scope: string) => new ToolCatalog(createTaskTools(registry, scope, "work"), new PolicyEngine(), "test");
  const oldWorkspace = catalog(workspace);
  const otherWorkspace = catalog(displayedRoot);
  const caller = { principal: createPrincipal("scope-principal", CAPABILITIES, ["work"]), sessionId: "scope-session" };
  const agent = { agentId: "scope-owner", agentName: "Original owner" };
  const task = await oldWorkspace.invoke("tasks.create", caller, {
    title: "Original Task", projectRoot: originalRoot, status: "running", ...agent,
  }) as DesktopTaskSummary;
  const input = { taskId: task.id, ...agent };
  const heartbeat = () => oldWorkspace.invoke("tasks.heartbeat", caller, input) as Promise<DesktopTaskHeartbeatResult>;
  const sql = new DatabaseSync(databasePath);
  try {
    const storedRoot = sql.prepare("SELECT execution_root FROM tasks WHERE id = ?").get(task.id);
    expect(storedRoot?.execution_root).toBe(workspace);
    // Change only the display directory; the existing execution directory stays pinned.
    sql.prepare("UPDATE task_projects SET root = ?, normalized_root = ? WHERE id = ?")
      .run(displayedRoot, displayedRoot.toLowerCase(), task.projectId);
    const details = await oldWorkspace.invoke("tasks.get", caller, { taskId: task.id }) as DesktopTaskDetail;
    expect(details.task.projectRoot).toBe(displayedRoot);
    registry.addUserMessage(task.id, "Continue the original Task");
    expect((await heartbeat()).task.projectRoot).toBe(displayedRoot);
    const inbox = registry.inboxForSession(caller.principal.id, caller.sessionId, workspace);
    expect(inbox?.entries[0]).toMatchObject({ projectRoot: displayedRoot, task: { id: task.id }, pendingUserMessages: [{ content: "Continue the original Task" }] });
    expect(registry.inboxForSession(caller.principal.id, caller.sessionId, displayedRoot)?.entries[0]?.task.id).toBe(task.id);
    expect(registry.inboxForSession(caller.principal.id, "another-session", workspace)).toBeNull();
    expect(await otherWorkspace.invoke("tasks.heartbeat", caller, input)).toMatchObject({ task: { id: task.id } });
    await expect(oldWorkspace.invoke("tasks.heartbeat", caller, { ...input, agentId: "another-owner" }))
      .rejects.toMatchObject({ code: "POLICY_DENIED" });
    await expect(oldWorkspace.invoke("tasks.heartbeat", {
      ...caller, principal: createPrincipal("another-principal", CAPABILITIES, ["work"]),
    }, input)).rejects.toMatchObject({ code: "TASK_NOT_FOUND" });

    for (const executionRoot of [workspace, displayedRoot]) {
      expect(registry.attachActivity({
        toolName: "terminal.exec", principalId: caller.principal.id, sessionId: caller.sessionId,
        projectRoot: executionRoot, title: "Authorized workspace activity", category: "terminal", startedAt: new Date().toISOString(),
      }).id).toBe(task.id);
    }
    await expect(otherWorkspace.invoke("tasks.claim", caller, { ...input, expectedCurrentAgentId: "stale-owner" }))
      .rejects.toMatchObject({ code: "POLICY_DENIED", status: 409 });
    expect(await otherWorkspace.invoke("tasks.unassign", caller, input)).toMatchObject({ agent: { id: null } });
    await expect(oldWorkspace.invoke("tasks.claim", caller, { ...input, expectedCurrentAgentId: agent.agentId }))
      .rejects.toMatchObject({ code: "POLICY_DENIED", status: 409 });
    expect(await oldWorkspace.invoke("tasks.claim", { ...caller, sessionId: "reclaimed-session" }, { ...input, expectedCurrentAgentId: null }))
      .toMatchObject({ agent: { id: agent.agentId } });
    expect(sql.prepare("SELECT execution_root FROM tasks WHERE id = ?").get(task.id)?.execution_root).toBe(workspace);
  } finally {
    sql.close();
  }
});

it("reconnects the real authenticated owner to a moved legacy Task without granting its directory", async () => {
  const { registry, databasePath, root, workspace } = await fixture();
  const movedRoot = join(root, "myworkflow"), principalId = "chatgpt-web", agentId = "original-owner";
  await mkdir(movedRoot);
  await writeFile(join(movedRoot, "private.txt"), "Outside the authorized workspace");
  const task = registry.createTask({ title: "项目盘点与开发分工", agentId, agentName: "Original owner", status: "running" }, principalId, workspace);
  const sql = new DatabaseSync(databasePath);
  // Fixture-only snapshot of an already-moved legacy card, with no recorded execution directory.
  sql.prepare("UPDATE tasks SET execution_root = NULL WHERE id = ?").run(task.id);
  sql.prepare("UPDATE task_projects SET root = ?, normalized_root = ? WHERE id = ?")
    .run(movedRoot, movedRoot.toLowerCase(), task.projectId);
  registry.addUserMessage(task.id, "Continue the same Task");
  registry.addUserMessage(task.id, "Keep directory authorization separate");
  const token = "fixture-" + "b".repeat(32);
  const runtime = await startGatewayRuntime({
    bearerToken: token, principalId, workspaceRoot: workspace, host: "127.0.0.1", port: 0,
    externalPermissionProfile: "workspace",
    auditPath: join(root, "gateway-audit.sqlite"),
    additionalToolDefinitionsFactory: ({ workspaceId, workspaceRoot }) => createTaskGatewayToolDefinitions(registry, workspaceRoot, workspaceId),
    ...createTaskGatewaySessionCallbacks(registry),
  });
  const client = new Client({ name: "moved-task-regression", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL(runtime.endpoint), {
    requestInit: { headers: { Authorization: "Bearer " + token } },
  });
  const invoke = async (name: string, input: Record<string, unknown>) => {
    const reply = await client.callTool({ name, arguments: input });
    const payload = reply.structuredContent as {
      result: DesktopTaskHeartbeatResult & DesktopTaskSummary & { error?: { code: string } };
      operatorInbox?: DesktopTaskInbox;
    };
    return { ...payload, isError: reply.isError === true };
  };
  try {
    await client.connect(transport as unknown as Transport);
    const input = { taskId: task.id, agentId };
    expect((await invoke("tasks.get", { taskId: task.id })).result.task).toMatchObject({ id: task.id, projectRoot: movedRoot });
    expect(registry.inboxForSession(principalId, transport.sessionId!, workspace)).toBeNull();
    const heartbeat = await invoke("tasks.heartbeat", input);
    expect(heartbeat.result.error).toBeUndefined();
    expect(heartbeat.isError).toBe(false);
    expect(heartbeat.result.pendingUserMessages.map(message => message.content))
      .toEqual(["Continue the same Task", "Keep directory authorization separate"]);
    expect((await invoke("system.info", {})).operatorInbox?.entries[0]?.task.id).toBe(task.id);
    expect(registry.inboxForSession(principalId, "unbound", workspace)).toBeNull();
    expect(registry.inboxForSession("other-principal", transport.sessionId!, workspace)).toBeNull();
    const sequence = heartbeat.result.pendingUserMessages.at(-1)!.sequence;
    expect((await invoke("tasks.heartbeat", { ...input, acknowledgeThroughSequence: sequence })).result.pendingUserMessages).toEqual([]);
    expect((await invoke("tasks.update", { ...input, summary: "Continuing the original Task" })).isError).toBe(false);
    expect((await invoke("tasks.message.send", { ...input, content: "Context received" })).isError).toBe(false);
    const markdown = [{ type: "markdown", text: "Text only" }];
    expect((await invoke("tasks.message.send", { ...input, content: "Text only", blocks: markdown })).isError).toBe(false);
    expect((await invoke("tasks.heartbeat", { ...input, agentId: "wrong-owner" })).result.error).toMatchObject({ code: "POLICY_DENIED" });
    const grouped = await invoke("tasks.create", { title: "Outside logical project", projectRoot: movedRoot, agentId });
    expect(grouped.isError).toBe(false);
    expect(grouped.result.projectRoot).toBe(movedRoot);
    expect(registry.taskForWorkspace(grouped.result.id, workspace).id).toBe(grouped.result.id);
    expect(() => registry.taskForWorkspace(grouped.result.id, movedRoot)).toThrowError(expect.objectContaining({ code: "PATH_ESCAPE" }));
    expect((await invoke("files.read", { path: "../myworkflow/private.txt" })).result.error).toMatchObject({ code: "PATH_REJECTED" });
    expect((await invoke("tasks.message.send", { ...input, content: "Image", blocks: [{ type: "image", path: "../myworkflow/private.png", alt: "Outside" }] })).result.error).toMatchObject({ code: "PATH_ESCAPE" });
    for (const image of [{ type: "image", path: "../myworkflow/private.png", alt: "Outside" }]) {
      const blocks = [{ type: "tabs", tabs: [{ id: "image", label: "Image", blocks: [image] }] }];
      expect((await invoke("tasks.message.send", { ...input, content: "Image", blocks })).result.error).toMatchObject({ code: "PATH_ESCAPE" });
    }
    const catalog = new ToolCatalog(createTaskTools(registry, workspace, "work"), new PolicyEngine(), "test");
    const principal = createPrincipal(principalId, CAPABILITIES, ["work"]);
    await expect(catalog.invoke("tasks.heartbeat", { principal }, input)).resolves.toMatchObject({ task: { id: task.id } });
    await expect(catalog.invoke("tasks.message.send", { principal }, { ...input, content: "Text only", blocks: markdown })).resolves.toMatchObject({ task: { id: task.id } });
    expect((await invoke("tasks.message.send", { ...input, agentId: "wrong-owner", content: "Text only", blocks: markdown })).result.error).toMatchObject({ code: "POLICY_DENIED" });
    await expect(catalog.invoke("tasks.heartbeat", { principal: createPrincipal("other-principal", CAPABILITIES, ["work"]), sessionId: "other" }, input))
      .rejects.toMatchObject({ code: "TASK_NOT_FOUND" });
    expect((await fetch(runtime.endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status).toBe(401);
    expect(sql.prepare("SELECT execution_root FROM tasks WHERE id = ?").get(task.id)?.execution_root).toBeNull();
    expect(registry.requiredTask(task.id)).toMatchObject({ projectRoot: movedRoot, agent: { id: agentId, principalId }, summary: "Continuing the original Task" });
  } finally {
    await client.close();
    await runtime.stop();
    sql.close();
  }
});
