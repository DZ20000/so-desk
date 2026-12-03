import { randomBytes, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { expect, it, vi } from "vitest";
import type { DesktopTaskDetail, DesktopTaskSummary, TaskParticipant, TaskParticipantDirectory, TaskParticipantRequest } from "../../packages/control-plane-contract/src/index.js";
import { startGatewayRuntime } from "../../apps/gateway/src/runtime.js";
import { createTaskGatewaySessionCallbacks, createTaskGatewayToolDefinitions } from "../../packages/control-plane/src/task-gateway-integration.js";
import { fixture } from "./task-registry-fixture.js";

type Fixture = Awaited<ReturnType<typeof fixture>>;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
async function connection(f: Fixture, principal: string) {
  const token = randomBytes(32).toString("base64url");
  const gateway = await startGatewayRuntime({ bearerToken: token, principalId: principal, workspaceRoot: f.workspace,
    workspaceId: "participant-fixture", auditPath: join(f.root, principal + "-audit.sqlite"), port: 0,
    externalPermissionProfile: "bypass", watchToolPacks: false, runCompletionNotificationsEnabled: false,
    additionalToolDefinitions: createTaskGatewayToolDefinitions(f.registry, f.workspace, "participant-fixture"),
    ...createTaskGatewaySessionCallbacks(f.registry) });
  const clients: Client[] = [];
  const connect = async () => {
    const client = new Client({ name: principal + "-fixture", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(gateway.endpoint), { requestInit: { headers: { Authorization: "Bearer " + token } } });
    await client.connect(transport as unknown as Transport); clients.push(client);
    return { client, transport };
  };
  const first = await connect();
  return { ...first, connect, terminate: async () => {
    const response = await fetch(gateway.endpoint, { method: "DELETE", headers: { Authorization: "Bearer " + token, "mcp-session-id": first.transport.sessionId! }, signal: AbortSignal.timeout(10_000) });
    expect(response.status).toBe(200); await response.arrayBuffer();
  }, close: async () => { for (const client of clients) await client.close(); await gateway.stop(); } };
}
async function call<T>(client: Client, name: string, args: Record<string, unknown>, metadata?: Record<string, unknown>): Promise<T> {
  const value = await client.callTool({ name, arguments: args, ...(metadata ? { _meta: metadata } : {}) });
  expect(value.isError, JSON.stringify(value)).not.toBe(true);
  const body = value.structuredContent as { result?: T } & T;
  return body.result ?? body;
}
async function denied(client: Client, name: string, args: Record<string, unknown>) {
  const value = await client.callTool({ name, arguments: args });
  expect(value.isError, JSON.stringify(value)).toBe(true);
}
async function approve(owner: Client, task: DesktopTaskSummary, request: TaskParticipantRequest) {
  const directory = await call<TaskParticipantDirectory>(owner, "tasks.participants.list", { taskId: task.id });
  return call<TaskParticipantRequest>(owner, "tasks.participants.manage", { taskId: task.id, agentId: task.agent.id!,
    expectedOwnerEpoch: directory.ownerEpoch, participantId: request.id, expectedRevision: request.revision, action: "approve" });
}

it("authorizes an exact authenticated contributor, preserves signed replies and keeps personal ACK separate from owner control", async () => {
  const f = await fixture(), owner = await connection(f, "owner-principal"), member = await connection(f, "contributor-principal");
  try {
    const manifest = await member.client.listTools();
    expect(manifest.tools.map(tool => tool.name)).toContain("tasks.participants.request");
    const task = await call<DesktopTaskSummary>(owner.client, "tasks.create", { title: "Private owner title", status: "planning",
      agentId: "owner", agentName: "Owner Agent", currentStep: "Owner controls progress" });
    f.registry.addUserMessage(task.id, "Do not acknowledge this on the owner's behalf");
    const request = await call<TaskParticipantRequest>(member.client, "tasks.participants.request", {
      taskId: task.id, agentId: "renderer", agentName: "Renderer Agent", assignment: "Review the actual renderer" });
    expect(request.identity).toEqual({ principalId: "contributor-principal", sessionId: member.transport.sessionId });
    expect(request.unreadUserMessageCount).toBe(0);
    expect(JSON.stringify(request)).not.toContain("Private owner title");
    await denied(member.client, "tasks.get", { taskId: task.id });
    await denied(member.client, "tasks.message.send", { taskId: task.id, agentId: "renderer", content: "Not approved" });
    const granted = await approve(owner.client, task, request);
    expect(granted.state).toBe("active");
    const other = await member.connect();
    await denied(other.client, "tasks.get", { taskId: task.id });
    await denied(member.client, "tasks.message.send", { taskId: task.id, agentId: "owner", agentName: "Owner Agent", content: "Spoofed owner" });
    await denied(member.client, "tasks.message.send", { taskId: task.id, agentId: "renderer", agentName: "Impersonated name", content: "Spoofed name" });
    await writeFile(join(f.workspace, "participant.png"), png);
    const posted = await call<DesktopTaskDetail>(member.client, "tasks.message.send", { taskId: task.id, agentId: "renderer", content: "Renderer evidence",
      blocks: [{ type: "image", path: "participant.png", alt: "Fixture evidence" },
        { type: "choices", questionId: "review", prompt: "Review result", options: [{ id: "accept", label: "Accept" }] }] });
    const reply = posted.messages.find(message => message.content === "Renderer evidence")!;
    expect(reply).toMatchObject({ agentId: "renderer", agentName: "Renderer Agent", taskId: task.id, role: "assistant" });
    expect(posted.task.agent.id).toBe("owner"); expect(posted.task.currentStep).toBe("Owner controls progress");
    expect(posted.task.unreadUserMessageCount).toBe(1);
    const personal = await call<TaskParticipant>(member.client, "tasks.participants.check_in", { taskId: task.id, agentId: "renderer",
      workStatus: "done", acknowledgeThroughSequence: reply.sequence });
    expect(personal.unreadUserMessageCount).toBe(0);
    expect(f.registry.requiredTask(task.id).unreadUserMessageCount).toBe(1);
    await denied(member.client, "tasks.update", { taskId: task.id, agentId: "renderer", status: "succeeded" });
    await denied(member.client, "tasks.unassign", { taskId: task.id, agentId: "owner" });
    await denied(member.client, "tasks.claim", { taskId: task.id, agentId: "renderer", agentName: "Renderer Agent", expectedCurrentAgentId: "owner" });
    const directory = await call<TaskParticipantDirectory>(owner.client, "tasks.participants.list", { taskId: task.id });
    const current = directory.participants.find(value => value.id === request.id)!;
    await call(owner.client, "tasks.participants.manage", { taskId: task.id, agentId: "owner", expectedOwnerEpoch: directory.ownerEpoch,
      participantId: current.id, expectedRevision: current.revision, action: "revoke" });
    await denied(member.client, "tasks.get", { taskId: task.id });
    await denied(member.client, "tasks.messages.list", { taskId: task.id });
    await denied(member.client, "tasks.attachments.read_image", { taskId: task.id, attachmentId: reply.attachments![0]!.id });
    await denied(member.client, "tasks.message.send", { taskId: task.id, agentId: "renderer", content: "After revocation" });
    expect(f.registry.detail(task.id).messages.find(message => message.id === reply.id)).toMatchObject({ agentId: "renderer" });
  } finally { await member.close(); await owner.close(); }
}, 30_000);

it("limits merged image and question access to the current source relation, revocation and transport lifetime", async () => {
  const f = await fixture(), owner = await connection(f, "owner-merged"), member = await connection(f, "member-merged");
  try {
    const source = f.registry.createTask({ title: "Source context", status: "succeeded", agentId: "source", agentName: "Source Agent" }, "owner-merged", f.workspace);
    const task = await call<DesktopTaskSummary>(owner.client, "tasks.create", { title: "Shared main", status: "planning", agentId: "main", agentName: "Main Agent" });
    await writeFile(join(f.workspace, "source.png"), png);
    await f.registry.addAgentReply(source.id, "Original question and image", "source", "Source Agent", "owner-merged", null, f.workspace,
      [{ type: "image", path: "source.png", alt: "Original" }, { type: "choices", questionId: "original", prompt: "Original decision", options: [{ id: "yes", label: "Yes" }] }]);
    const original = f.registry.detail(source.id).messages.find(message => message.role === "assistant")!;
    const preview = f.registry.organizeTasks({ mode: "preview", operation: "merge", projectId: source.projectId, taskIds: [source.id], targetTaskId: task.id });
    f.registry.organizeTasks({ mode: "apply", operation: "merge", projectId: source.projectId, tasks: [preview.items[0]!.ref], target: preview.items[1]!.ref });
    const request = await call<TaskParticipantRequest>(member.client, "tasks.participants.request", { taskId: task.id, agentId: "reviewer", agentName: "Review Agent" });
    await approve(owner.client, task, request);
    const detail = await call<DesktopTaskDetail>(member.client, "tasks.get", { taskId: task.id });
    expect(detail.messages.find(message => message.id === original.id)?.blocks).toEqual(original.blocks);
    const rawImage = await member.client.callTool({ name: "tasks.attachments.read_image", arguments: {
      taskId: task.id, sourceTaskId: source.id, attachmentId: original.attachments![0]!.id } });
    expect(rawImage.isError, JSON.stringify(rawImage)).not.toBe(true);
    expect(Array.isArray(rawImage.content) && rawImage.content.some((block: unknown) =>
      block !== null && typeof block === "object" && "type" in block && block.type === "image")).toBe(true);
    await denied(member.client, "tasks.get", { taskId: source.id });
    const unrelated = f.registry.createTask({ title: "Unrelated private task", status: "succeeded", agentId: "other" }, "owner-merged", f.workspace);
    await denied(member.client, "tasks.attachments.read_image", { taskId: task.id, sourceTaskId: unrelated.id, attachmentId: original.attachments![0]!.id });
    const input = { taskId: task.id, content: "Yes", attachmentIds: [], requestId: randomUUID(),
      replyAnswer: { messageId: original.id, questionId: "original", optionId: "yes" } };
    const answered = await f.registry.addUserMessageWithAttachments(input);
    expect(answered.replyAnswerReceipt?.sourceMessageId).toBe(original.id);
    const savedAnswer = answered.replyAnswerReceipt!.messageId;
    f.registry.organizeTasks({ mode: "apply", operation: "restore", projectId: source.projectId,
      tasks: [{ taskId: source.id, expectedUpdatedAt: f.registry.requiredTask(source.id).updatedAt }] });
    await denied(member.client, "tasks.attachments.read_image", { taskId: task.id, sourceTaskId: source.id, attachmentId: original.attachments![0]!.id });
    await expect(f.registry.addUserMessageWithAttachments({ ...input, requestId: randomUUID() })).rejects.toThrow();
    expect(f.registry.detail(task.id).messages.some(message => message.id === savedAnswer)).toBe(true);
    await member.terminate();
    expect(() => f.registry.detailForPrincipal(task.id, "member-merged", 20, undefined, member.transport.sessionId)).toThrow();
    expect(f.registry.requiredTask(task.id).agent.id).toBe("main");
  } finally { await member.close(); await owner.close(); }
}, 30_000);

it("blocks a same-principal contributor from owner APIs and invalidates grants permanently across owner epochs", async () => {
  const f = await fixture(), principal = "shared-principal", ownerContext = { principalId: principal, sessionId: "owner-session" };
  const task = f.registry.createTask({ title: "Same principal fixture", status: "planning", agentId: "owner", agentName: "Owner" }, principal, f.workspace, "agent", ownerContext.sessionId);
  const context = { principalId: principal, sessionId: "contributor-session" }, store = f.registry.participantStore();
  const request = store.request({ taskId: task.id, agentId: "contributor", agentName: "Contributor" }, context);
  store.manage({ taskId: task.id, agentId: "owner", expectedOwnerEpoch: 0, participantId: request.id, expectedRevision: request.revision, action: "approve" }, ownerContext);
  expect(() => f.registry.heartbeat({ taskId: task.id, agentId: "owner" }, principal, context.sessionId)).toThrow();
  expect(() => f.registry.updateTask({ taskId: task.id, agentId: "owner", status: "succeeded" }, principal, context.sessionId)).toThrow();
  expect(() => f.registry.unassignTask({ taskId: task.id, agentId: "owner" }, principal, context.sessionId)).toThrow();
  expect(() => f.registry.claimTask({ taskId: task.id, agentId: "owner", agentName: "Owner", expectedCurrentAgentId: "owner" }, principal, context.sessionId)).toThrow();
  const now = Date.now(); vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now + 46_000);
  f.registry.claimTask({ taskId: task.id, agentId: "replacement", agentName: "Replacement", expectedCurrentAgentId: "owner" }, principal, "replacement-session");
  expect(store.ownerEpoch(task.id)).toBe(1);
  expect(() => f.registry.detailForPrincipal(task.id, principal, 20, undefined, context.sessionId)).toThrow();
  expect(() => f.registry.addAgentMessage(task.id, "Cannot revive", "assistant", "contributor", undefined, principal, context.sessionId)).toThrow();
  vi.setSystemTime(now + 92_000);
  f.registry.claimTask({ taskId: task.id, agentId: "owner", agentName: "Owner", expectedCurrentAgentId: "replacement" }, principal, "owner-return-session");
  expect(store.ownerEpoch(task.id)).toBe(2);
  expect(() => store.checkIn({ taskId: task.id, agentId: "contributor" }, context)).toThrow();
  expect(f.registry.requiredTask(task.id).agent.id).toBe("owner");
});


it("keeps participant grants in the authenticated logical session across physical transports", async () => {
  const f = await fixture(), owner = await connection(f, "logical-owner"), member = await connection(f, "logical-member");
  try {
    const task = await call<DesktopTaskSummary>(owner.client, "tasks.create", {
      title: "Logical session boundary", status: "planning", agentId: "owner", agentName: "Owner" });
    const metadata = { "openai/session": "child-chat-A", "openai/subject": "fixture-user" };
    const request = await call<TaskParticipantRequest>(member.client, "tasks.participants.request", {
      taskId: task.id, agentId: "child", agentName: "Child" }, metadata);
    expect(request.identity.principalId).toBe("logical-member");
    expect(request.identity.sessionId).toMatch(/^conversation-/);
    expect(request.identity.sessionId).not.toBe(member.transport.sessionId);
    await approve(owner.client, task, request);
    const second = await member.connect();
    expect(second.transport.sessionId).not.toBe(member.transport.sessionId);
    // Identical authenticated principal and host metadata deliberately share one logical epoch.
    // This preserves host connection rotation; it is not isolation from holders of the same Bearer.
    const continued = await call<DesktopTaskDetail>(second.client, "tasks.get", { taskId: task.id }, metadata);
    expect(continued.task.agent.id).toBe("owner");
    await call(second.client, "tasks.message.send", {
      taskId: task.id, agentId: "child", content: "Logical session continued" }, metadata);
    expect(f.registry.detail(task.id).messages.find(message => message.content === "Logical session continued"))
      .toMatchObject({ agentId: "child", agentName: "Child" });
    const changed = await second.client.callTool({ name: "tasks.get", arguments: { taskId: task.id },
      _meta: { ...metadata, "openai/session": "child-chat-B" } });
    expect(changed.isError).toBe(true);
    const noHost = await second.client.callTool({ name: "tasks.get", arguments: { taskId: task.id } });
    expect(noHost.isError).toBe(true);
    const selfAsserted = await second.client.callTool({ name: "tasks.get",
      arguments: { taskId: task.id, _meta: metadata } });
    expect(selfAsserted.isError).toBe(true);
    expect(f.registry.requiredTask(task.id).agent.id).toBe("owner");
  } finally { await member.close(); await owner.close(); }
}, 30_000);
