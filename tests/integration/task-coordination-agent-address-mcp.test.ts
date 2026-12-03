import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { expect, it } from "vitest";
import type {
  DesktopTaskSummary, SendTaskCoordinationMessageResult, TaskCoordinationInbox,
  TaskCoordinationOutbox, TaskCoordinationPending, AcknowledgeTaskCoordinationThroughResult,
} from "../../packages/control-plane-contract/src/index.js";
import { startGatewayRuntime } from "../../apps/gateway/src/runtime.js";
import { createTaskGatewaySessionCallbacks, createTaskGatewayToolDefinitions } from "../../packages/control-plane/src/task-gateway-integration.js";
import { fixture } from "./task-registry-fixture.js";

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function connection(f: Fixture, principalId: string) {
  const token = randomBytes(32).toString("base64url");
  const gateway = await startGatewayRuntime({
    bearerToken: token, principalId, workspaceRoot: f.workspace, workspaceId: "agent-address-fixture",
    auditPath: join(f.root, principalId + "-audit.sqlite"), runPath: join(f.root, principalId + "-runs.sqlite"), port: 0,
    externalPermissionProfile: "bypass", watchToolPacks: false, runCompletionNotificationsEnabled: false,
    additionalToolDefinitions: createTaskGatewayToolDefinitions(f.registry, f.workspace, "agent-address-fixture"),
    ...createTaskGatewaySessionCallbacks(f.registry),
  });
  const clients: Array<{ client: Client; transport: StreamableHTTPClientTransport }> = [];
  const connect = async () => {
    const client = new Client({ name: principalId + "-address-fixture", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(gateway.endpoint), {
      requestInit: { headers: { Authorization: "Bearer " + token } },
    });
    await client.connect(transport as unknown as Transport);
    const entry = { client, transport }; clients.push(entry); return entry;
  };
  try {
    return { ...await connect(), connect, close: async () => {
      for (const { client, transport } of clients) {
        if (transport.sessionId !== undefined) {
          const response = await fetch(gateway.endpoint, { method: "DELETE",
            headers: { Authorization: "Bearer " + token, "mcp-session-id": transport.sessionId },
            signal: AbortSignal.timeout(10_000) });
          expect(response.status).toBe(200); await response.arrayBuffer();
        }
        await client.close();
      }
      await gateway.stop();
    } };
  } catch (error) { await gateway.stop(); throw error; }
}

async function call<T>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const response = await client.callTool({ name, arguments: args });
  expect(response.isError, JSON.stringify(response)).not.toBe(true);
  expect(response.structuredContent).toMatchObject({ schemaVersion: "scr.mcp-tool-result/v2" });
  return (response.structuredContent as { result: T }).result;
}

async function denied(client: Client, name: string, args: Record<string, unknown>) {
  expect((await client.callTool({ name, arguments: args })).isError).toBe(true);
}

it("advertises and executes exact Agent addressing across authenticated HTTP principals without forwarding mail after takeover", async () => {
  const f = await fixture();
  const connections: Array<Awaited<ReturnType<typeof connection>>> = [];
  try {
    const a = await connection(f, "sender-principal"); connections.push(a);
    const b = await connection(f, "recipient-principal"); connections.push(b);
    const catalog = await a.client.listTools();
    const sendTool = catalog.tools.find(tool => tool.name === "tasks.coordination.send")!;
    expect(sendTool.inputSchema.properties).toHaveProperty("expectedRecipientAgentId", expect.objectContaining({ type: "string" }));
    expect(sendTool.inputSchema.required).not.toContain("expectedRecipientAgentId");
    expect(await call(a.client, "capabilities.describe", { toolName: "tasks.coordination.send" })).toMatchObject({
      name: "tasks.coordination.send", version: "2.3.0",
      inputSchema: { properties: { expectedRecipientAgentId: { type: "string" } } },
    });
    expect(await call(a.client, "capabilities.describe", { toolName: "tasks.coordination.reply" })).toMatchObject({ version: "2.3.0" });

    const sender = await call<DesktopTaskSummary>(a.client, "tasks.create", {
      title: "Exact mail sender", status: "running", agentId: "sender", agentName: "Sender",
    });
    const recipient = await call<DesktopTaskSummary>(b.client, "tasks.create", {
      title: "Exact mail recipient", status: "running", agentId: "recipient", agentName: "Recipient",
    });
    expect(sender.agent.principalId).toBe("sender-principal");
    expect(recipient.agent.principalId).toBe("recipient-principal");
    const source = { sourceTaskId: sender.id, sourceSessionId: "mail-sender", sourceAgentId: "sender" };
    const oldMailbox = { taskId: recipient.id, sessionId: "mail-recipient", agentId: "recipient" };
    const request = { ...source, targetTaskId: recipient.id, expectedRecipientAgentId: "recipient",
      content: "Addressed to the verified recipient Agent.", idempotencyKey: "exact" };
    const read = await call<SendTaskCoordinationMessageResult>(a.client, "tasks.coordination.send", request);
    expect(read.message.recipient).toMatchObject({ addressMode: "agent", intendedAgentId: "recipient" });
    expect((await call<TaskCoordinationInbox>(b.client, "tasks.coordination.inbox", oldMailbox)).messages)
      .toEqual([expect.objectContaining({ id: read.message.id, recipient: expect.objectContaining({ deliveredAgentId: "recipient" }) })]);
    const queuedRequest = { ...request, deliveryMode: "piggyback", idempotencyKey: "queued-exact" };
    const queued = await call<SendTaskCoordinationMessageResult>(a.client, "tasks.coordination.send", queuedRequest);
    await denied(a.client, "tasks.coordination.inbox", oldMailbox);
    await denied(a.client, "tasks.heartbeat", { taskId: recipient.id, agentId: "recipient" });

    await call(b.client, "tasks.unassign", { taskId: recipient.id, agentId: "recipient" });
    const next = await b.connect();
    await call(next.client, "tasks.claim", { taskId: recipient.id, agentId: "replacement",
      agentName: "Replacement", expectedCurrentAgentId: null });
    const newMailbox = { taskId: recipient.id, sessionId: "mail-replacement", agentId: "replacement" };
    const returned = await next.client.callTool({ name: "system.info", arguments: {} });
    expect(returned.isError).not.toBe(true);
    expect(returned.structuredContent).not.toHaveProperty("coordinationInbox");
    expect((await call<TaskCoordinationInbox>(next.client, "tasks.coordination.inbox", newMailbox)).messages).toEqual([]);
    expect(await call<TaskCoordinationPending>(next.client, "tasks.coordination.pending", { agentId: "replacement" }))
      .toMatchObject({ totalPendingMessageCount: 0 });
    await denied(next.client, "tasks.coordination.thread", { ...newMailbox, correlationId: read.message.correlationId });
    await denied(next.client, "tasks.coordination.acknowledge", { ...newMailbox, messageId: read.message.id });
    await denied(next.client, "tasks.coordination.reply", { sourceTaskId: recipient.id, sourceSessionId: "mail-replacement",
      sourceAgentId: "replacement", replyToMessageId: read.message.id, content: "Cannot answer old Agent mail.", idempotencyKey: "wrong-reply" });
    expect(await call<AcknowledgeTaskCoordinationThroughResult>(next.client, "tasks.coordination.acknowledgeThrough",
      { ...newMailbox, throughSequence: queued.message.recipientSequence })).toMatchObject({ changedCount: 0, pendingCount: 0 });

    const outbox = await call<TaskCoordinationOutbox>(a.client, "tasks.coordination.outbox",
      { taskId: sender.id, sessionId: "mail-sender", agentId: "sender" });
    expect(outbox.messages.map(message => message.deliveryState)).toEqual(["recipient-changed", "recipient-changed"]);
    expect(outbox.messages[0]).toMatchObject({ deliveredAt: expect.any(String), readAt: expect.any(String),
      recipient: { deliveredAgentId: "recipient" } });
    expect(await call<SendTaskCoordinationMessageResult>(a.client, "tasks.coordination.send", queuedRequest))
      .toMatchObject({ created: false, message: { id: queued.message.id, deliveryState: "recipient-changed" } });
    await denied(a.client, "tasks.coordination.send", { ...queuedRequest, idempotencyKey: "stale-new-operation" });
    await denied(a.client, "tasks.coordination.send", { ...queuedRequest, expectedRecipientAgentId: "replacement" });
    await denied(a.client, "tasks.coordination.send", { ...queuedRequest, expectedRecipientAgentId: null, idempotencyKey: "invalid-agent" });

    const { expectedRecipientAgentId: _, ...legacyRequest } = request;
    const legacy = await call<SendTaskCoordinationMessageResult>(a.client, "tasks.coordination.send",
      { ...legacyRequest, idempotencyKey: "task-addressed" });
    expect(legacy.message.recipient.addressMode).toBe("task");
    expect((await call<TaskCoordinationInbox>(next.client, "tasks.coordination.inbox", newMailbox)).messages.map(message => message.id))
      .toEqual([legacy.message.id]);
    const fresh = await call<SendTaskCoordinationMessageResult>(a.client, "tasks.coordination.send",
      { ...request, expectedRecipientAgentId: "replacement", idempotencyKey: "new-exact-address" });
    const reply = await call<SendTaskCoordinationMessageResult>(next.client, "tasks.coordination.reply", {
      sourceTaskId: recipient.id, sourceSessionId: "mail-replacement", sourceAgentId: "replacement",
      replyToMessageId: fresh.message.id, content: "Exact reply to the original sending Agent.", idempotencyKey: "exact-reply",
    });
    expect(reply.message.recipient).toMatchObject({ addressMode: "agent", intendedAgentId: "sender" });
    expect(f.registry.requiredTask(sender.id).agent.id).toBe("sender");
    expect(f.registry.requiredTask(recipient.id).agent.id).toBe("replacement");
  } finally {
    for (const active of connections.reverse()) await active.close();
  }
}, 30_000);
