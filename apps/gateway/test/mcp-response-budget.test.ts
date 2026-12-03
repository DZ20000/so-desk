import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { describe, expect, it, vi } from "vitest";
import { CAPABILITIES, createPrincipal, jsonResponseSize, mcpPrimaryResponse, MemoryAuditStore, PolicyEngine } from "@sovereign/runtime-core";
import { defineTool, objectSchema, ToolCatalog } from "@sovereign/toolkit";
import { createGatewayApplication } from "../src/app.js";
import { CapabilityDirectory, createCapabilityDirectoryTools } from "../src/capability-directory.js";
import { createMcpToolCompletion, type GatewayTaskCoordinationInboxRequest, type GatewayTaskOperatorInboxRequest } from "../src/mcp-tool-completion.js";
import { conversationListProperties, conversationListShape, listConversations } from "../src/conversation-list.js";

const principal = createPrincipal("owner", CAPABILITIES, []);
const inboxTool = defineTool({
  name: "tasks.inbox", version: "1.0.0", title: "Inbox", description: "Isolated capability fixture.",
  category: "tasks", requiredCapabilities: ["tasks.read"], sideEffect: "read", destructive: false,
  permissionLevel: "observe", approvalMode: "none",
}, {}, () => null);
const catalog = (list: ReturnType<typeof defineTool>) => new ToolCatalog([inboxTool, list], new PolicyEngine(), "fixture");

function operatorPage(content: string, count: number, taskId = "current-task", pendingCount = 3) {
  return {
    schemaVersion: "scr.task-inbox/v1", generatedAt: "2026-11-26T00:00:00Z",
    totalPendingUserMessageCount: pendingCount, totalTaskCount: 1, truncated: count < pendingCount, taskId,
    entries: count === 0 ? [] : [{
      task: { id: taskId }, pendingUserMessages: Array.from({ length: count }, (_, i) => ({ sequence: i + 1, content })),
    }],
    ...(count < pendingCount ? { nextCall: { tool: "tasks.messages.list", arguments: { taskId, afterSequence: count, limit: 1 } } } : {}),
  };
}
function coordinationPage(request: GatewayTaskCoordinationInboxRequest, content: string, count: number, taskId = "current-task", pendingCount = 2) {
  return {
    schemaVersion: "scr.task-coordination-piggyback/v1" as const, advisory: true as const,
    taskId, sessionId: request.sessionId, generatedAt: "2026-11-26T00:00:00Z",
    pendingCount: pendingCount - count, truncated: count < pendingCount,
    messages: Array.from({ length: count }, (_, i) => ({
      id: "coord-" + i, deliveryMode: "piggyback", content,
      sender: { taskId: "sender", agentId: "agent", agentName: "Fixture agent" },
      recipient: { taskId, principalCurrent: true },
    })),
  };
}

async function roundtrip(input: Record<string, unknown>, text: string, facade = false, hugeTitle = false) {
  const operatorRequests: GatewayTaskOperatorInboxRequest[] = [];
  const coordinationRequests: GatewayTaskCoordinationInboxRequest[] = [];
  const committed: string[] = [];
  const tool = defineTool({
    name: "conversations.list", version: "2.0.0", title: "Conversations", description: "Isolated real MCP projection.",
    category: "conversation", requiredCapabilities: ["tasks.read"], sideEffect: "read",
    destructive: false, permissionLevel: "observe", approvalMode: "none",
    inputSchema: objectSchema(conversationListProperties, []),
  }, conversationListShape, (_context, args) => listConversations({ call: async () => ({
    threads: Array.from({ length: 30 }, (_, i) => ({
      id: "thread-" + i, kind: "chatgpt", title: (hugeTitle ? '字'.repeat(30_000) : '完整😀"\\\n'.repeat(20)) + i, status: "idle",
    })), nextCursor: null, sidebar: { private: "must not return" },
  }) }, args));
  const directory = new CapabilityDirectory({ audit: new MemoryAuditStore() });
  const activeCatalog = new ToolCatalog([inboxTool, tool, ...createCapabilityDirectoryTools(directory)], new PolicyEngine(), "fixture");
  directory.bind({
    definitions: () => activeCatalog.definitions, manifest: () => activeCatalog.manifest,
    describeAuthorization: () => null,
    invoke: (context, name, args) => activeCatalog.invoke(name, context, args),
    toolPacks: () => ({
      schemaVersion: "scr.tool-packs/status/v1", configFile: "tool-packs.json", generation: 1,
      enabled: [], available: [], manifestDigest: activeCatalog.manifest.digest,
      toolCount: activeCatalog.definitions.length, lastReloadAt: null, lastError: null,
    }),
  });
  const token = "fixture-" + "a".repeat(32);
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const host = "127.0.0.1:" + (server.address() as AddressInfo).port;
  const gateway = createGatewayApplication({
    catalog: activeCatalog, runtimeVersion: "fixture", allowedHosts: [host], allowedOrigins: [],
    bearerGrants: [{ token, principal }],
    onTaskOperatorInbox: request => {
      operatorRequests.push(request);
      for (let count = 3; count >= 0; count--) {
        const page = operatorPage(text, count);
        if (request.fits?.(page) !== false) return page;
      }
      throw new Error("Minimum scoped operator continuation did not fit.");
    },
    onTaskCoordinationInbox: request => {
      coordinationRequests.push(request);
      for (let count = 2; count >= 0; count--) {
        const page = coordinationPage(request, text, count);
        if (request.fits?.(page) !== false) {
          committed.push(...page.messages.map(message => message.id));
          return page;
        }
      }
      throw new Error("Minimum coordination pending summary did not fit.");
    },
  });
  server.on("request", gateway.app);
  const client = new Client({ name: "isolated-budget-test", version: "1" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("http://" + host + "/mcp"), {
      requestInit: { headers: { Authorization: "Bearer " + token } },
    }) as unknown as Transport);
    const reply = await client.callTool(facade ? { name: "capabilities.execute", arguments: { toolName: "conversations.list", input } }
      : { name: "conversations.list", arguments: input }) as CallToolResult;
    return { reply, operatorRequests, coordinationRequests, committed };
  } finally {
    await client.close();
    await gateway.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

describe("whole MCP list-response budgets", () => {
  it("counts real HTTP MCP text, structured copies and escaping, preserving both deferred inbox continuations", async () => {
    const { reply, operatorRequests, coordinationRequests, committed } = await roundtrip({}, '大😀"\\\n'.repeat(2000));
    expect(reply.isError, JSON.stringify((reply.structuredContent as Record<string, unknown>)?.result)).not.toBe(true);
    const structured = reply.structuredContent as Record<string, any>;
    const size = jsonResponseSize(reply);
    expect(size.utf8Bytes).toBeLessThanOrEqual(32_768);
    expect(size.estimatedTokens).toBeLessThanOrEqual(8000);
    expect(structured.result.responseBudget).toMatchObject(size);
    expect(structured.result.threads.length).toBeGreaterThan(0);
    expect(structured.result.page.nextCursor).toEqual(expect.any(String));
    expect(structured).not.toHaveProperty("sidebar");
    expect(structured.operatorInbox).toMatchObject({
      entries: [], totalPendingUserMessageCount: 3, truncated: true,
      nextCall: { tool: "tasks.messages.list", arguments: { taskId: "current-task", afterSequence: 0, limit: 1 } },
    });
    expect(structured.coordinationInbox).toMatchObject({ messages: [], pendingCount: 2, truncated: true });
    expect(committed).toEqual([]);
    expect(operatorRequests[0]?.fits).toEqual(expect.any(Function));
    expect(coordinationRequests[0]?.fits).toEqual(expect.any(Function));
    const firstText = reply.content[0];
    expect(firstText?.type).toBe("text");
    if (firstText?.type === "text") {
      expect(firstText.text).toContain("none were delivered");
      expect(firstText.text).toContain("Do not acknowledge undelivered");
      expect(firstText.text).not.toContain("through tasks.heartbeat only after");
    }
  });

  it("delivers only complete messages and measures the exact final self-reported size", async () => {
    const text = '中文😀"\\'.repeat(80);
    const { reply, committed } = await roundtrip({ limit: 2 }, text);
    const value = reply.structuredContent as Record<string, any>;
    expect(reply.isError).not.toBe(true);
    expect(value.result.responseBudget).toMatchObject(jsonResponseSize(reply));
    expect(value.operatorInbox.entries[0].pendingUserMessages.length).toBeGreaterThan(0);
    for (const message of value.operatorInbox.entries[0].pendingUserMessages) expect(message.content).toBe(text);
    const delivered = value.coordinationInbox.messages;
    expect(committed).toEqual(delivered.map((message: any) => message.id));
    for (const message of delivered) expect(message.content).toBe(text);
    expect(jsonResponseSize(reply).estimatedTokens).toBeLessThanOrEqual(8000);
  });

  it("retains pending summaries within the smallest allowed list budget", async () => {
    const { reply, committed } = await roundtrip({ maxBytes: 8192, maxEstimatedTokens: 3072 }, "large".repeat(4000));
    expect(reply.isError).not.toBe(true);
    expect(jsonResponseSize(reply).utf8Bytes).toBeLessThanOrEqual(8192);
    expect(jsonResponseSize(reply).estimatedTokens).toBeLessThanOrEqual(3072);
    const value = reply.structuredContent as Record<string, any>;
    expect(value.operatorInbox.entries).toEqual([]);
    expect(value.operatorInbox.nextCall.arguments.taskId).toBe("current-task");
    expect(value.coordinationInbox.messages).toEqual([]);
    expect(committed).toEqual([]);
  });

  it("budgets the actual stable facade wrapper, including its nested result and both inboxes", async () => {
    const { reply, committed } = await roundtrip({ maxBytes: 8192, maxEstimatedTokens: 3072 }, "large".repeat(4000), true);
    expect(reply.isError).not.toBe(true);
    const value = reply.structuredContent as Record<string, any>;
    expect(value.result).toMatchObject({ schemaVersion: "scr.capabilities/execution/v1", targetToolName: "conversations.list" });
    expect(value.result.result.responseBudget).toMatchObject(jsonResponseSize(reply));
    expect(value.operatorInbox.nextCall.arguments.taskId).toBe("current-task");
    expect(value.coordinationInbox.messages).toEqual([]);
    expect(jsonResponseSize(reply).estimatedTokens).toBeLessThanOrEqual(3072);
    expect(committed).toEqual([]);
  });

  it.each([false, true])("keeps maximum legal inbox metadata at the primary half-budget boundary (facade=%s)", async facade => {
    const make = (length: number) => ({
      threads: [{ id: "a", title: "x".repeat(length) }],
      responseBudget: { scope: "call-tool-result", maxBytes: 8192, maxEstimatedTokens: 3072 },
    });
    let low = 0, high = 4096;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (jsonResponseSize(mcpPrimaryResponse(make(mid))).utf8Bytes <= 4096) low = mid;
      else high = mid - 1;
    }
    const primary = make(low);
    expect(jsonResponseSize(mcpPrimaryResponse(primary)).utf8Bytes).toBeGreaterThan(4092);
    const tool = defineTool({
      name: "fixture", version: "1", title: "Fixture", description: "Boundary fixture.", category: "system",
      requiredCapabilities: ["tasks.read"], sideEffect: "read", destructive: false, permissionLevel: "observe", approvalMode: "none",
    }, {}, () => null);
    const taskId = "t".repeat(128), sessionId = "s".repeat(128);
    const complete = createMcpToolCompletion(catalog(tool), principal,
      request => {
        const empty = coordinationPage(request, "", 0, taskId, Number.MAX_SAFE_INTEGER);
        expect(request.fits?.(empty)).toBe(true);
        return empty;
      },
      request => {
        const empty = operatorPage("", 0, taskId, Number.MAX_SAFE_INTEGER);
        expect(request.fits?.(empty)).toBe(true);
        return empty;
      });
    const reply = await complete(facade ? "capabilities.execute" : "conversations.list", sessionId,
      facade ? { schemaVersion: "scr.capabilities/execution/v1", targetToolName: "conversations.list", manifestDigest: "0".repeat(64), result: primary } : primary);
    const value = reply.structuredContent as Record<string, any>;
    expect(value.operatorInbox.nextCall.arguments.taskId).toBe(taskId);
    expect(value.coordinationInbox.messages).toEqual([]);
    expect(value.operatorInbox.totalPendingUserMessageCount).toBe(Number.MAX_SAFE_INTEGER);
    expect(value.coordinationInbox.pendingCount).toBe(Number.MAX_SAFE_INTEGER);
    const actual = facade ? value.result.result : value.result;
    expect(actual.threads).toEqual(primary.threads);
    expect(actual.responseBudget).toMatchObject(jsonResponseSize(reply));
    expect(jsonResponseSize(reply).utf8Bytes).toBeLessThanOrEqual(8192);
    expect(jsonResponseSize(reply).estimatedTokens).toBeLessThanOrEqual(3072);
  });

  it.each([false, true])("keeps oversized-first-record errors bounded with both pending inboxes (facade=%s)", async facade => {
    const { reply, committed } = await roundtrip({ maxBytes: 8192, maxEstimatedTokens: 3072 }, "large".repeat(4000), facade, true);
    expect(reply.isError).toBe(true);
    const value = reply.structuredContent as Record<string, any>;
    expect(value.result.error.code).toBe("POLICY_DENIED");
    expect(value.result.responseBudget).toMatchObject({ maxBytes: 8192, maxEstimatedTokens: 3072, ...jsonResponseSize(reply) });
    expect(value.operatorInbox.nextCall.arguments.taskId).toBe("current-task");
    expect(value.coordinationInbox.messages).toEqual([]);
    expect(jsonResponseSize(reply).estimatedTokens).toBeLessThanOrEqual(3072);
    expect(committed).toEqual([]);
  });

  it("returns an explicit invalid-budget error while still bounding its automatic inbox delivery", async () => {
    const { reply, committed } = await roundtrip({ maxBytes: 1 }, "large".repeat(4000), true);
    expect(reply.isError).toBe(true);
    const value = reply.structuredContent as Record<string, any>;
    expect(value.result.error.code).toBe("INVALID_INPUT");
    expect(value.result.responseBudget).toMatchObject({ maxBytes: 32768, maxEstimatedTokens: 8000, ...jsonResponseSize(reply) });
    expect(committed).toEqual([]);
    expect(jsonResponseSize(reply).estimatedTokens).toBeLessThanOrEqual(8000);
  });

  it("does not impose a list budget or alter a mutation result that happens to contain a similar field", async () => {
    const tool = defineTool({
      name: "fixture", version: "1.0.0", title: "Fixture", description: "Fixture",
      category: "system", requiredCapabilities: ["system.read"], sideEffect: "read", destructive: false,
      permissionLevel: "observe", approvalMode: "none",
    }, {}, () => null);
    const provider = vi.fn((_request: GatewayTaskOperatorInboxRequest) => null);
    const complete = createMcpToolCompletion(catalog(tool), principal, undefined, provider);
    const result = { value: "complete".repeat(10_000), responseBudget: { scope: "call-tool-result", maxBytes: 10, maxEstimatedTokens: 1 } };
    const reply = await complete("tasks.message.send", "session", result);
    expect((reply.structuredContent as Record<string, unknown>).result).toEqual(result);
    expect(provider.mock.calls[0]?.[0]).not.toHaveProperty("fits");
  });
});
