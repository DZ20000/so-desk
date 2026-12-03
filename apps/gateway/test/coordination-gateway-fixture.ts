import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { CAPABILITIES, createPrincipal, PolicyEngine, RuntimeError } from "@sovereign/runtime-core";
import { defineTool, ToolCatalog } from "@sovereign/toolkit";
import { createGatewayApplication, type GatewayApplication } from "../src/app.js";
import type {
  GatewayTaskCoordinationInbox,
  GatewayTaskCoordinationInboxProvider,
  GatewayTaskCoordinationInboxRequest,
  GatewayTaskOperatorInboxProvider,
  GatewayTaskOperatorInboxRequest,
} from "../src/mcp-tool-completion.js";

export const primaryToken = "fixture-" + "a".repeat(32);
export const secondToken = "fixture-" + "b".repeat(32);
export const imageBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMBAAZqNRAAAAAASUVORK5CYII=";
export const coordinationReaders = [
  "tasks.coordination.directory", "tasks.coordination.pending", "tasks.coordination.inbox",
  "tasks.coordination.outbox", "tasks.coordination.thread",
] as const;
export const hostMeta = (id: string) => ({ "openai/session": id, "openai/subject": "test-user" });

export function envelope(request: GatewayTaskCoordinationInboxRequest, taskId = "task-recipient"): GatewayTaskCoordinationInbox {
  return {
    schemaVersion: "scr.task-coordination-piggyback/v1", advisory: true,
    taskId, sessionId: request.sessionId, generatedAt: new Date().toISOString(),
    pendingCount: 1, truncated: false,
    messages: [{
      id: "message-" + taskId, deliveryMode: "piggyback",
      sender: { taskId: "task-sender", taskTitle: "Sender", sessionId: "source-session",
        agentId: "source-agent", agentName: "Source Agent" },
      recipient: { taskId, principalCurrent: true, deliveredSessionId: request.sessionId },
      content: "Advisory for " + taskId,
    }],
  };
}

export interface CoordinationFixture {
  readonly gateway: GatewayApplication;
  readonly providerRequests: GatewayTaskCoordinationInboxRequest[];
  provider: GatewayTaskCoordinationInboxProvider;
  operatorPending: boolean;
  operatorProvider: GatewayTaskOperatorInboxProvider | undefined;
  readonly operatorRequests: GatewayTaskOperatorInboxRequest[];
  initialize(bearer?: string): Promise<{ sessionId: string; instructions: string }>;
  call(sessionId: string, toolName: string, metadata?: Record<string, unknown>, bearer?: string, args?: object): Promise<CallToolResult>;
  tools(sessionId: string): Promise<Record<string, unknown>>;
  blockNextTool(): { started: Promise<void>; release: () => void };
  close(): Promise<void>;
}

export async function fixture(): Promise<CoordinationFixture> {
  let server: Server;
  let gateway: GatewayApplication;
  let sequence = 0;
  let releaseBlock: (() => void) | undefined;
  let toolEntered: (() => void) | undefined;
  let blocked: Promise<void> | undefined;
  const providerRequests: GatewayTaskCoordinationInboxRequest[] = [];
  const operatorRequests: GatewayTaskOperatorInboxRequest[] = [];
  const definitions = [
    "fixture.echo", "fixture.fail", "fixture.returned-error", "fixture.wait", "fixture.normalize-fail",
    "files.read_image", "tasks.inbox", "tasks.heartbeat", ...coordinationReaders,
    "tasks.coordination.acknowledge", "tasks.coordination.reply",
  ].map(name => defineTool({
    name, version: "1.0.0", title: name, description: "Isolated gateway transport fixture.",
    category: "system", requiredCapabilities: ["system.read"], sideEffect: "read",
    destructive: false, permissionLevel: "observe", approvalMode: "none",
  }, name === "tasks.inbox" ? { taskLimit: z.number().int().optional(), messageLimit: z.number().int().optional() } : {}, async context => {
    if (name === "fixture.fail") throw new RuntimeError("INVALID_INPUT", "Main tool failure.", 400);
    if (name === "fixture.returned-error") return { error: { code: "FIXTURE_ERROR", message: "Returned error value." } };
    if (name === "files.read_image") return { mimeType: "image/png", imageBase64, bytes: 68 };
    if (name === "tasks.inbox") return {
      totalPendingUserMessageCount: state.operatorPending ? 1 : 0,
      tasks: state.operatorPending ? [{ taskId: "human-task", content: "Human operator request." }] : [],
    };
    if (name === "fixture.wait") {
      toolEntered?.();
      await blocked;
    }
    return { toolName: name, principalId: context.principal.id, sessionId: context.sessionId, value: 42 };
  }));
  const catalog = new ToolCatalog(definitions, new PolicyEngine(), "0.1.9");
  const state: CoordinationFixture = {
    get gateway() { return gateway; },
    providerRequests,
    provider: request => envelope(request),
    operatorPending: false,
    operatorRequests,
    operatorProvider: () => ({ totalPendingUserMessageCount: state.operatorPending ? 1 : 0,
      tasks: state.operatorPending ? [{ taskId: "human-task", content: "Human operator request." }] : [] }),
    async initialize(bearer = primaryToken) {
      const response = await rpc({ jsonrpc: "2.0", id: ++sequence, method: "initialize", params: {
        protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "isolated-coordination", version: "1" },
      } }, undefined, bearer);
      if (response.status !== 200 || !response.session) throw new Error("MCP initialization failed.");
      return { sessionId: response.session, instructions: String((response.body.result as Record<string, unknown>)?.instructions ?? "") };
    },
    async call(sessionId, toolName, metadata, bearer = primaryToken, args = {}) {
      const response = await rpc({ jsonrpc: "2.0", id: ++sequence, method: "tools/call",
        params: { name: toolName, arguments: args, ...(metadata ? { _meta: metadata } : {}) },
      }, sessionId, bearer);
      if (response.status !== 200) throw new Error("MCP request failed: " + response.status);
      return response.body.result as CallToolResult;
    },
    async tools(sessionId) {
      const response = await rpc({ jsonrpc: "2.0", id: ++sequence, method: "tools/list" }, sessionId, primaryToken);
      return response.body.result as Record<string, unknown>;
    },
    blockNextTool() {
      const started = new Promise<void>(resolve => { toolEntered = resolve; });
      blocked = new Promise<void>(resolve => { releaseBlock = resolve; });
      return { started, release: () => releaseBlock?.() };
    },
    async close() {
      releaseBlock?.();
      await gateway.close();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
  gateway = createGatewayApplication({
    catalog, runtimeVersion: "0.1.9", allowedHosts: ["127.0.0.1"], allowedOrigins: [],
    bearerGrants: [
      { token: primaryToken, principal: createPrincipal("owner", CAPABILITIES, []) },
      { token: secondToken, principal: createPrincipal("other-owner", CAPABILITIES, []) },
    ],
    normalizeToolInput: request => {
      if (request.toolName === "fixture.normalize-fail") throw new RuntimeError("INVALID_INPUT", "Normalization failed.", 400);
      return request.input;
    },
    onTaskOperatorInbox: request => {
      operatorRequests.push(request);
      return state.operatorProvider?.(request);
    },
    onTaskCoordinationInbox: request => {
      providerRequests.push(request);
      return state.provider(request);
    },
  });
  server = createServer(gateway.app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return state;

  async function rpc(body: unknown, sessionId: string | undefined, bearer: string) {
    const bytes = JSON.stringify(body);
    return await new Promise<{ status: number; session?: string; body: Record<string, unknown> }>((resolve, reject) => {
      const request = httpRequest({
        hostname: "127.0.0.1", port: (server.address() as AddressInfo).port, path: "/mcp", method: "POST",
        headers: { Host: "127.0.0.1", Authorization: "Bearer " + bearer,
          Accept: "application/json, text/event-stream", "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(bytes)),
          ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
        },
      }, response => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.once("end", () => resolve({
          status: response.statusCode ?? 0,
          ...(typeof response.headers["mcp-session-id"] === "string" ? { session: response.headers["mcp-session-id"] } : {}),
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
        }));
      });
      request.once("error", reject);
      request.end(bytes);
    });
  }
}
