import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defineTool } from "../../../packages/toolkit/src/index.js";
import { expect } from "vitest";

import { startGatewayRuntime } from "../../../apps/gateway/src/runtime.js";
import type {
  DesktopTaskInbox,
  DesktopTaskSummary,
  TaskCoordinationPiggybackInbox,
} from "../../../packages/control-plane-contract/src/index.js";
import {
  createTaskGatewaySessionCallbacks,
  createTaskGatewayToolDefinitions,
} from "../../../packages/control-plane/src/task-gateway-integration.js";
import { TaskRegistry } from "../../../packages/control-plane/src/task-registry.js";

export interface ToolReply<T = unknown> {
  readonly isError?: boolean;
  readonly content?: readonly { readonly type: string; readonly text?: string }[];
  readonly structuredContent?: {
    readonly schemaVersion: string;
    readonly result: T;
    readonly operatorInbox?: DesktopTaskInbox;
    readonly coordinationInbox?: TaskCoordinationPiggybackInbox;
  };
}

type Metadata = Readonly<Record<string, unknown>>;
type Call = <T = unknown>(name: string, input?: Readonly<Record<string, unknown>>) => Promise<ToolReply<T>>;

export interface CoordinationAgent {
  readonly task: DesktopTaskSummary;
  readonly agentId: string;
  readonly transportId: string;
  readonly call: Call;
  readonly source: { sourceTaskId: string; sourceSessionId: string; sourceAgentId: string };
  readonly mailbox: { taskId: string; sessionId: string; agentId: string };
}

export function primary<T>(reply: ToolReply<T>): T {
  expect(reply.isError, JSON.stringify(reply.content)).not.toBe(true);
  expect(reply.structuredContent?.schemaVersion).toBe("scr.mcp-tool-result/v2");
  expect(reply.structuredContent).toHaveProperty("result");
  const resultText = JSON.stringify(reply.structuredContent!.result, null, 2);
  expect(reply.content?.[0]?.type).toBe("text");
  expect(reply.content?.[0]?.text?.slice(0, resultText.length)).toBe(resultText);
  return reply.structuredContent!.result;
}

export function coordinationIds(reply: ToolReply): readonly string[] {
  return reply.structuredContent?.coordinationInbox?.messages.map(message => message.id) ?? [];
}

export function textBlocks(reply: ToolReply): string {
  return reply.content?.filter(item => item.type === "text").map(item => item.text ?? "").join("\n") ?? "";
}

export function conversation(id: string): Metadata {
  return { "openai/session": id, "openai/subject": "synthetic-user" };
}

export async function createCoordinationMcpFixture() {
  const root = await mkdtemp(join(tmpdir(), "scr-coordination-http-"));
  const workspaceRoot = join(root, "workspace");
  await mkdir(workspaceRoot);
  const registry = new TaskRegistry({ databasePath: join(root, "tasks.sqlite") });
  const bearer = randomBytes(32).toString("base64url");
  let requestId = 0;
  let releaseHold!: () => void;
  let enteredHold!: (sessionId: string) => void;
  const holdReleased = new Promise<void>(resolve => { releaseHold = resolve; });
  const holdEntered = new Promise<string>(resolve => { enteredHold = resolve; });
  const holdTool = defineTool({
    name: "fixture.hold", version: "1.0.0", title: "Hold fixture read",
    description: "Wait for the test to release this read operation.", category: "system",
    requiredCapabilities: ["system.read"], sideEffect: "read", destructive: false,
    permissionLevel: "observe", approvalMode: "none",
  }, {}, async context => {
    enteredHold(context.sessionId ?? "unbound");
    await holdReleased;
    return { held: true };
  });

  let runtime: Awaited<ReturnType<typeof startGatewayRuntime>>;
  try {
    runtime = await startGatewayRuntime({
      bearerToken: bearer, workspaceRoot, workspaceId: "coordination-http",
      auditPath: join(root, "audit.sqlite"), runPath: join(root, "runs.sqlite"),
      port: 0, principalId: "chatgpt-web", externalPermissionProfile: "bypass",
      watchToolPacks: false, runCompletionNotificationsEnabled: false,
      ...createTaskGatewaySessionCallbacks(registry),
      additionalToolDefinitionsFactory: ({ workspaceRoot: boundRoot, workspaceId }) => [
        ...createTaskGatewayToolDefinitions(registry, boundRoot, workspaceId),
        holdTool,
      ],
    });
  } catch (error) {
    registry.close();
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    throw error;
  }

  const headers = (transportId?: string): Record<string, string> => ({
    Authorization: "Bearer " + bearer, Origin: new URL(runtime.endpoint).origin,
    Accept: "application/json, text/event-stream", "Content-Type": "application/json",
    ...(transportId === undefined ? {} : { "Mcp-Session-Id": transportId }),
  });
  const rpc = (body: unknown, transportId?: string, signal = AbortSignal.timeout(10_000)) => fetch(runtime.endpoint, {
    method: "POST", headers: headers(transportId),
    body: JSON.stringify(body), signal,
  });

  async function transport(): Promise<string> {
    const response = await rpc({
      jsonrpc: "2.0", id: ++requestId, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {},
        clientInfo: { name: "coordination-http-fixture", version: "1.0.0" } },
    });
    expect(response.status).toBe(200);
    const id = response.headers.get("mcp-session-id");
    expect(id).toBeTypeOf("string");
    await response.arrayBuffer();
    const initialized = await rpc({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }, id!);
    expect([200, 202]).toContain(initialized.status);
    await initialized.arrayBuffer();
    return id!;
  }

  async function call<T = unknown>(
    transportId: string, name: string, input: Readonly<Record<string, unknown>> = {}, metadata?: Metadata,
  ): Promise<ToolReply<T>> {
    const response = await rpc({
      jsonrpc: "2.0", id: ++requestId, method: "tools/call",
      params: { name, arguments: input, ...(metadata === undefined ? {} : { _meta: metadata }) },
    }, transportId);
    expect(response.status).toBe(200);
    const body = await response.json() as { result?: ToolReply<T>; error?: unknown };
    expect(body.error).toBeUndefined();
    expect(body.result).toBeDefined();
    return body.result!;
  }

  async function agent(
    agentId: string, options: { transportId?: string; metadata?: Metadata } = {},
  ): Promise<CoordinationAgent> {
    const transportId = options.transportId ?? await transport();
    const agentCall: Call = <T = unknown>(name: string, input: Readonly<Record<string, unknown>> = {}) =>
      call<T>(transportId, name, input, options.metadata);
    const task = primary(await agentCall<DesktopTaskSummary>("tasks.create", {
      projectRoot: workspaceRoot, projectName: "Coordination HTTP fixture",
      title: "Task " + agentId, category: "development", status: "running",
      agentId, agentName: "Agent " + agentId, idempotencyKey: "create-" + agentId,
    }));
    expect(task.agent).toMatchObject({ id: agentId, principalId: "chatgpt-web", presence: "online" });
    return {
      task, agentId, transportId, call: agentCall,
      source: { sourceTaskId: task.id, sourceSessionId: "mail-" + agentId, sourceAgentId: agentId },
      mailbox: { taskId: task.id, sessionId: "mail-" + agentId, agentId },
    };
  }

  return {
    registry, transport, call, agent, holdEntered, releaseHold,
    beginCall(transportId: string, name: string, input: Readonly<Record<string, unknown>>) {
      const id = ++requestId, abort = new AbortController();
      const response = rpc({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: input } }, transportId, abort.signal);
      return { id, response, abort: () => abort.abort() };
    },
    async cancelRequest(transportId: string, id: number) {
      const response = await rpc({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "Isolated test cancellation" } }, transportId);
      expect([200, 202]).toContain(response.status);
      await response.arrayBuffer();
    },
    async deleteTransport(transportId: string) {
      const response = await fetch(runtime.endpoint, {
        method: "DELETE", headers: headers(transportId), signal: AbortSignal.timeout(10_000),
      });
      expect(response.status).toBe(200);
      await response.arrayBuffer();
    },
    async close() {
      releaseHold();
      try { await runtime.stop(); }
      finally {
        registry.close();
        await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
      }
    },
  };
}

export type CoordinationMcpFixture = Awaited<ReturnType<typeof createCoordinationMcpFixture>>;
