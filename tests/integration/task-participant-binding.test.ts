import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { expect, it } from "vitest";
import type { DesktopTaskSummary, TaskParticipantDirectory, TaskParticipantRequest } from "../../packages/control-plane-contract/src/index.js";
import { startGatewayRuntime } from "../../apps/gateway/src/runtime.js";
import { createTaskGatewaySessionCallbacks, createTaskGatewayToolDefinitions } from "../../packages/control-plane/src/task-gateway-integration.js";
import { TaskRegistry } from "../../packages/control-plane/src/task-registry.js";
import { fixture } from "./task-registry-fixture.js";

type Fixture = Awaited<ReturnType<typeof fixture>>;
async function connection(f: Fixture, principalId: string) {
  const token = randomBytes(32).toString("base64url");
  const gateway = await startGatewayRuntime({ bearerToken: token, principalId, workspaceRoot: f.workspace,
    workspaceId: "child-binding-fixture", auditPath: join(f.root, principalId + "-audit.sqlite"), port: 0,
    externalPermissionProfile: "bypass", watchToolPacks: false, runCompletionNotificationsEnabled: false,
    additionalToolDefinitions: createTaskGatewayToolDefinitions(f.registry, f.workspace, "child-binding-fixture"),
    ...createTaskGatewaySessionCallbacks(f.registry) });
  const clients: Array<{ client: Client; transport: StreamableHTTPClientTransport; closed: boolean }> = [];
  async function connect() {
    const client = new Client({ name: principalId + "-fixture", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(gateway.endpoint), {
      requestInit: { headers: { Authorization: "Bearer " + token } } });
    await client.connect(transport as unknown as Transport);
    const entry = { client, transport, closed: false }; clients.push(entry);
    return { ...entry, terminate: async () => {
      const response = await fetch(gateway.endpoint, { method: "DELETE", headers: {
        Authorization: "Bearer " + token, "mcp-session-id": transport.sessionId! } });
      expect(response.status).toBe(200); await response.arrayBuffer(); entry.closed = true;
    } };
  }
  return { ...await connect(), connect, close: async () => {
    for (const entry of clients) {
      if (!entry.closed && entry.transport.sessionId) {
        const response = await fetch(gateway.endpoint, { method: "DELETE", headers: {
          Authorization: "Bearer " + token, "mcp-session-id": entry.transport.sessionId } });
        await response.arrayBuffer();
      }
      await entry.client.close();
    }
    await gateway.stop();
  } };
}
async function call<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const response = await client.callTool({ name, arguments: args });
  expect(response.isError, JSON.stringify(response)).not.toBe(true);
  return (response.structuredContent as { result: T }).result;
}
async function denied(client: Client, name: string, args: Record<string, unknown>) {
  expect((await client.callTool({ name, arguments: args })).isError).toBe(true);
}

it("records only an owner-checked intent and invalidates it across ownership epochs without granting a child seat", async () => {
  const f = await fixture(), context = { principalId: "intent-owner", sessionId: "owner-transport" };
  const task = f.registry.createTask({ title: "Intent fixture", status: "planning", agentId: "owner", agentName: "Owner" },
    context.principalId, f.workspace, "agent", context.sessionId);
  const host = createTaskGatewaySessionCallbacks(f.registry).taskParticipantBinding!;
  const input = { taskId: task.id, ownerAgentId: "owner", expectedOwnerEpoch: 0,
    childAgentId: "child", childAgentName: "Child", assignment: "  Review the implementation  " };
  const intent = host.prepare(input, context);
  expect(intent).toEqual({ taskId: task.id, ownerAgentId: "owner", ownerEpoch: 0,
    childAgentId: "child", childAgentName: "Child", assignment: "Review the implementation" });
  expect(f.registry.participantStore().snapshot(task.id)).toEqual([]);
  expect(f.registry.requiredTask(task.id).agent.id).toBe("owner");
  expect(host.inspect(intent, context)).toEqual({ state: "waiting-for-request", nativeSessionBinding: "unverified", candidateRequests: [] });
  expect(() => host.prepare(input, { ...context, sessionId: "unbound" })).toThrow();
  expect(() => host.prepare(input, { principalId: "unrelated", sessionId: "foreign" })).toThrow();
  expect(() => host.prepare({ ...input, expectedOwnerEpoch: 1 }, context)).toThrow();
  expect(() => host.prepare({ ...input, childAgentId: "owner" }, context)).toThrow();
  expect(() => host.inspect(intent, { principalId: "unrelated", sessionId: "foreign" })).toThrowError(
    expect.objectContaining({ code: "TASK_NOT_FOUND" }));
  f.registry.unassignTask({ taskId: task.id, agentId: "owner" }, context.principalId);
  const currentContext = { ...context, sessionId: "owner-transport-2" };
  f.registry.claimTask({ taskId: task.id, agentId: "owner", agentName: "Owner", expectedCurrentAgentId: null },
    currentContext.principalId, currentContext.sessionId);
  expect(host.inspect(intent, currentContext)).toEqual({ state: "invalidated", nativeSessionBinding: "unverified", candidateRequests: [] });
  expect(() => host.prepare(input, currentContext)).toThrow();
  const reopened = new TaskRegistry({ databasePath: f.databasePath });
  try {
    expect(reopened.participantStore().inspectBindingIntent(intent, context).state).toBe("invalidated");
    expect(reopened.participantStore().snapshot(task.id)).toEqual([]);
  } finally { reopened.close(); }
});

it("lets the verified child request after a same-name pending impostor and approves only the chosen real MCP session", async () => {
  const f = await fixture(), owner = await connection(f, "binding-owner"), children = await connection(f, "binding-children");
  try {
    const task = await call<DesktopTaskSummary>(owner.client, "tasks.create", {
      title: "Keep this Task owner", status: "planning", agentId: "owner", agentName: "Owner" });
    const context = { principalId: "binding-owner", sessionId: owner.transport.sessionId! };
    const host = createTaskGatewaySessionCallbacks(f.registry).taskParticipantBinding!;
    const intent = host.prepare({ taskId: task.id, ownerAgentId: "owner", expectedOwnerEpoch: 0,
      childAgentId: "expected-child", childAgentName: "Expected Child", assignment: "Inspect the current source" }, context);
    const requestInput = { taskId: task.id, agentId: intent.childAgentId, agentName: intent.childAgentName, assignment: intent.assignment };
    const wrong = await call<TaskParticipantRequest>(children.client, "tasks.participants.request", requestInput);
    const real = await children.connect();
    const right = await call<TaskParticipantRequest>(real.client, "tasks.participants.request", requestInput);
    expect(right.id).not.toBe(wrong.id);
    expect(right.identity).toEqual({ principalId: "binding-children", sessionId: real.transport.sessionId });
    await denied(children.client, "tasks.get", { taskId: task.id });
    await denied(real.client, "tasks.get", { taskId: task.id });
    expect(host.inspect(intent, context)).toMatchObject({ state: "awaiting-approval", nativeSessionBinding: "unverified" });
    expect(new Set(host.inspect(intent, context).candidateRequests.map(row => row.id))).toEqual(new Set([wrong.id, right.id]));
    const directory = await call<TaskParticipantDirectory>(owner.client, "tasks.participants.list", { taskId: task.id });
    const manage = { taskId: task.id, agentId: "owner", expectedOwnerEpoch: directory.ownerEpoch, expectedRevision: right.revision };
    await call(owner.client, "tasks.participants.manage", { ...manage, participantId: right.id, action: "approve" });
    await denied(owner.client, "tasks.participants.manage", { ...manage, participantId: wrong.id, action: "approve" });
    await denied(children.client, "tasks.message.send", { taskId: task.id, agentId: intent.childAgentId, content: "Wrong session" });
    // Both requests share Agent/principal. Revoking the wrong pending row must not close the approved lease.
    await call(owner.client, "tasks.participants.manage", { ...manage, participantId: wrong.id, action: "revoke" });
    await call(real.client, "tasks.message.send", { taskId: task.id, agentId: intent.childAgentId, content: "Signed child work" });
    expect(f.registry.detail(task.id).messages.find(message => message.content === "Signed child work")).toMatchObject({
      agentId: intent.childAgentId, agentName: intent.childAgentName });
    expect(f.registry.requiredTask(task.id).agent.id).toBe("owner");
    const inspected = host.inspect(intent, { principalId: "binding-children", sessionId: real.transport.sessionId! });
    expect(inspected).toMatchObject({ state: "participant-approved", nativeSessionBinding: "unverified" });
    expect(inspected.candidateRequests.every(row => !("identity" in row))).toBe(true);
    await real.terminate();
    expect(() => host.inspect(intent, { principalId: "binding-children", sessionId: right.identity.sessionId })).toThrow();
    const replacement = await children.connect();
    await denied(replacement.client, "tasks.get", { taskId: task.id });
    const renewed = await call<TaskParticipantRequest>(replacement.client, "tasks.participants.request", requestInput);
    expect(renewed.id).not.toBe(right.id); expect(renewed.state).toBe("requested");
    await denied(replacement.client, "tasks.message.send", { taskId: task.id, agentId: intent.childAgentId, content: "Not reapproved" });
  } finally { await children.close(); await owner.close(); }
}, 30_000);
