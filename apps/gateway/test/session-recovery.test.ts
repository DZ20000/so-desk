import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { CAPABILITIES, createPrincipal, PolicyEngine } from "@sovereign/runtime-core";
import { defineTool, ToolCatalog } from "@sovereign/toolkit";
import { createGatewayApplication } from "../src/app.js";
import { startMaintenanceGateway } from "../src/maintenance-runtime.js";

const token = "session-recovery-fixture-" + "a".repeat(32);
const otherToken = "session-recovery-fixture-" + "b".repeat(32);
const transactionId = "9bc0247c-bb0f-44a6-a5ab-a448ff388acb";
const cleanup: Array<() => Promise<void>> = [];
let sequence = 0;

interface Reply {
  readonly status: number;
  readonly session?: string;
  readonly body: Record<string, unknown>;
}
async function rpc(url: string, body?: unknown, session?: string, bearer = token, method = "POST"): Promise<Reply> {
  const endpoint = new URL(url), bytes = body === undefined ? "" : JSON.stringify(body);
  return await new Promise<Reply>((resolve, reject) => {
    const request = httpRequest(endpoint, {
      method,
      headers: {
        Authorization: "Bearer " + bearer,
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        ...(session === undefined ? {} : { "Mcp-Session-Id": session }),
        ...(bytes ? { "Content-Length": String(Buffer.byteLength(bytes)) } : {}),
      },
    }, response => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.once("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        const sessionHeader = response.headers["mcp-session-id"];
        resolve({
          status: response.statusCode ?? 0,
          ...(typeof sessionHeader === "string" ? { session: sessionHeader } : {}),
          body: text ? JSON.parse(text) as Record<string, unknown> : {},
        });
      });
    });
    request.setTimeout(5_000, () => request.destroy(new Error("Isolated HTTP request timed out.")));
    request.once("error", reject);
    request.end(bytes);
  });
}
const call = (name: string, args: Record<string, unknown> = {}, id: number | string = ++sequence) =>
  ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
function value(reply: Reply): Record<string, unknown> | undefined {
  return CallToolResultSchema.parse(reply.body.result).structuredContent?.result as Record<string, unknown> | undefined;
}
async function initialize(url: string, bearer = token): Promise<string> {
  const reply = await rpc(url, {
    jsonrpc: "2.0", id: ++sequence, method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "isolated-recovery", version: "1" } },
  }, undefined, bearer);
  expect(reply.status).toBe(200);
  expect(reply.session).toBeTypeOf("string");
  expect((await rpc(url, { jsonrpc: "2.0", method: "notifications/initialized" }, reply.session, bearer)).status).toBe(202);
  return reply.session!;
}
async function normalGateway() {
  const catalog = new ToolCatalog([
    defineTool({
      name: "session.inspect", version: "1.0.0", title: "Inspect isolated session",
      description: "Returns the authenticated context of this isolated fixture.", category: "system",
      requiredCapabilities: ["system.read"], sideEffect: "read", destructive: false,
      permissionLevel: "observe", approvalMode: "none",
    }, {}, context => ({ principalId: context.principal.id, sessionId: context.sessionId })),
  ], new PolicyEngine(), "0.1.8");
  const invoke = vi.spyOn(catalog, "invoke");
  let port = 0;
  // The Host header includes an ephemeral port, so update this listener's allowlist
  // before serving its first request; no production gateway or user profile is used.
  const hosts: string[] = [];
  let application: ReturnType<typeof createGatewayApplication>;
  const server: Server = createServer((request, response) => application.app(request, response));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  hosts.push("127.0.0.1:" + port);
  application = createGatewayApplication({
    runtimeVersion: "0.1.8", catalog, allowedHosts: hosts, allowedOrigins: [],
    bearerGrants: [
      { token, principal: createPrincipal("recovery-owner", CAPABILITIES, []) },
      { token: otherToken, principal: createPrincipal("recovery-other", CAPABILITIES, []) },
    ],
  });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await application.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  };
  cleanup.push(close);
  return { url: "http://127.0.0.1:" + port + "/mcp", application, invoke, close };
}

afterEach(async () => {
  await Promise.allSettled(cleanup.splice(0).reverse().map(close => close()));
});

describe("MCP recovery boundaries over real HTTP", () => {
  it("closes one authenticated session and permits an explicit fresh initialization without replay", async () => {
    const gateway = await normalGateway();
    const oldSession = await initialize(gateway.url);
    expect((await rpc(gateway.url, undefined, oldSession, otherToken, "DELETE")).status).toBe(403);
    expect(value(await rpc(gateway.url, call("session.inspect"), oldSession))?.principalId).toBe("recovery-owner");
    expect((await rpc(gateway.url, undefined, oldSession, token, "DELETE")).status).toBe(200);
    expect(gateway.application.sessionCount()).toBe(0);
    gateway.invoke.mockClear();
    const expired = await rpc(gateway.url, call("fixture.mutate", { value: "must not execute" }), oldSession);
    expect(expired.status).toBe(404);
    expect(expired.body.error).toMatchObject({ code: "INVALID_INPUT", message: "The MCP session does not exist." });
    expect(gateway.invoke).not.toHaveBeenCalled();
    const fresh = await initialize(gateway.url);
    expect(fresh).not.toBe(oldSession);
    expect(value(await rpc(gateway.url, call("session.inspect"), fresh))?.sessionId).toBe(fresh);
  });

  it("serves maintenance reads with an old session header, then requires a fresh normal-runtime handshake", async () => {
    const old = await normalGateway();
    const oldSession = await initialize(old.url);
    expect(value(await rpc(old.url, call("session.inspect"), oldSession))?.sessionId).toBe(oldSession);
    await old.close();

    const requested = vi.fn(async () => ({ queued: true }));
    const maintenance = await startMaintenanceGateway({
      transactionId, bearerToken: token, workerBearerToken: otherToken,
      service: {
        status: id => ({ transactionId: id, phase: "inspection-window", hostInstanceId: "isolated-host" }),
        request: requested,
        recordProgress: async () => ({}),
        releaseConnection: async () => ({}),
        recoverConnection: async () => ({}),
      },
    });
    cleanup.push(() => maintenance.close());
    // The same request id on separate HTTP requests must not collide in stateless mode.
    const observed = await Promise.all([1, 2].map(() =>
      rpc(maintenance.endpoint, call("capabilities.snapshot", {}, "retained-id"), oldSession)));
    for (const reply of observed) {
      expect(reply.status).toBe(200);
      expect(value(reply)).toMatchObject({
        mode: "maintenance", normalRuntimeAvailable: false,
        transaction: { transactionId, phase: "inspection-window", hostInstanceId: "isolated-host" },
      });
    }
    const denied = await rpc(maintenance.endpoint, call("fixture.mutate"), oldSession);
    expect(CallToolResultSchema.parse(denied.body.result).isError).toBe(true);
    expect(value(denied)).toMatchObject({ execution: "blocked-before-dispatch", normalRuntimeAvailable: false });
    // A cached ordinary tool name remains callable for passive status checks.
    const status = await rpc(maintenance.endpoint, call("system.info"), oldSession);
    expect(status.status).toBe(200);
    expect(value(status)).toMatchObject({ mode: "maintenance", transaction: { transactionId, phase: "inspection-window" } });
    expect(value(status)?.continuationInstructions).toContain("resume the same Task/run automatically");
    expect(requested).not.toHaveBeenCalled();
    expect((await rpc(maintenance.endpoint, call("capabilities.snapshot"), oldSession, "invalid-fixture-bearer")).status).toBe(401);

    const next = await normalGateway();
    const expired = await rpc(next.url, call("fixture.mutate"), oldSession);
    expect(expired.status).toBe(404);
    expect(next.invoke).not.toHaveBeenCalled();
    const fresh = await initialize(next.url);
    expect(fresh).not.toBe(oldSession);
    expect(value(await rpc(next.url, call("session.inspect"), fresh))?.principalId).toBe("recovery-owner");
  });
});
