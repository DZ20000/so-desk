import { createServer, request as httpRequest, type ClientRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CAPABILITIES, createPrincipal, PolicyEngine } from "@sovereign/runtime-core";
import { defineTool, ToolCatalog } from "@sovereign/toolkit";
import { createGatewayApplication, type GatewayApplication } from "../src/app.js";
import { envelope } from "./coordination-gateway-fixture.js";

const token = "fixture-" + "a".repeat(32);
const foreignToken = "fixture-" + "b".repeat(32);
const meta = (id: string) => ({ "openai/session": id, "openai/subject": "synthetic-user" });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
interface Invocation {
  readonly signal: AbortSignal;
  readonly principalId: string;
  readonly sessionId: string | null;
  readonly aborted: Promise<void>;
  readonly completed: Promise<void>;
  readonly release: () => void;
}
interface HttpReply {
  readonly status: number;
  readonly session?: string;
  readonly body?: Record<string, unknown>;
  readonly error?: Error;
}

let server: Server;
let gateway: GatewayApplication;
let sequence = 0;
const sockets = new Set<ClientRequest>();
const entered = new Map<string, ReturnType<typeof deferred<Invocation>>>();
let normalization: { label: string; started: ReturnType<typeof deferred<void>>; release: ReturnType<typeof deferred<void>> } | null = null;
let operatorHold: { started: ReturnType<typeof deferred<void>>; release: ReturnType<typeof deferred<void>> } | null = null;
let operatorReads = 0;
let coordinationPending = true;
let coordinationReads = 0;

function started(label: string): Promise<Invocation> {
  let item = entered.get(label);
  if (item === undefined) { item = deferred<Invocation>(); entered.set(label, item); }
  return item.promise;
}

beforeEach(async () => {
  entered.clear();
  normalization = null;
  operatorHold = null;
  operatorReads = 0;
  coordinationPending = true;
  coordinationReads = 0;
  const catalog = new ToolCatalog([
    defineTool({
      name: "fixture.wait", version: "1.0.0", title: "Wait for a controlled test event",
      description: "Isolated cancellation fixture.", category: "system", requiredCapabilities: ["system.read"],
      sideEffect: "read", destructive: false, permissionLevel: "observe", approvalMode: "none",
    }, { label: z.string(), wait: z.boolean().default(true), throwOnAbort: z.boolean().default(false) }, async (context, input) => {
      if (context.signal === undefined) throw new Error("Gateway did not supply an invocation signal.");
      const signal = context.signal;
      const abort = deferred<void>(), done = deferred<void>(), release = deferred<void>();
      const onAbort = () => abort.resolve();
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
      void started(input.label);
      entered.get(input.label)!.resolve({
        signal, principalId: context.principal.id, sessionId: context.sessionId ?? null,
        aborted: abort.promise, completed: done.promise, release: () => release.resolve(),
      });
      try {
        if (input.wait) await Promise.race([abort.promise, release.promise]);
        if (input.throwOnAbort && signal.aborted) throw new Error("Synthetic cancelled tool failure.");
        return { label: input.label, principalId: context.principal.id, sessionId: context.sessionId, cancelled: signal.aborted };
      } finally {
        signal.removeEventListener("abort", onAbort);
        done.resolve();
      }
    }),
    defineTool({
      name: "tasks.inbox", version: "1.0.0", title: "Controlled operator inbox",
      description: "Isolated explicit operator inbox fixture.", category: "system", requiredCapabilities: ["system.read"],
      sideEffect: "read", destructive: false, permissionLevel: "observe", approvalMode: "none",
    }, { taskLimit: z.number().optional(), messageLimit: z.number().optional() }, async () => {
      ++operatorReads;
      const hold = operatorHold;
      if (hold !== null) { hold.started.resolve(); await hold.release.promise; }
      return { totalPendingUserMessageCount: 0, tasks: [] };
    }),
  ], new PolicyEngine(), "0.1.9");
  gateway = createGatewayApplication({
    runtimeVersion: "0.1.9", catalog, allowedHosts: ["127.0.0.1"], allowedOrigins: [],
    bearerGrants: [
      { token, principal: createPrincipal("owner", CAPABILITIES, []) },
      { token: foreignToken, principal: createPrincipal("foreign", CAPABILITIES, []) },
    ],
    onTaskCoordinationInbox: request => {
      ++coordinationReads;
      if (!coordinationPending) return null;
      coordinationPending = false;
      return { ...envelope(request), pendingCount: 0 };
    },
    normalizeToolInput: async request => {
      const hold = normalization;
      if (hold !== null && request.input.label === hold.label) {
        hold.started.resolve();
        await hold.release.promise;
      }
      return request.input;
    },
  });
  server = createServer(gateway.app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  normalization?.release.resolve();
  operatorHold?.release.resolve();
  await gateway.close();
  for (const request of sockets) request.destroy();
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  sockets.clear();
});

function rpc(body: unknown, transport?: string, bearer = token, method = "POST") {
  const text = body === undefined ? "" : JSON.stringify(body);
  const result = deferred<HttpReply>(), closed = deferred<void>();
  const request = httpRequest({
    hostname: "127.0.0.1", port: (server.address() as AddressInfo).port, path: "/mcp", method,
    headers: {
      Host: "127.0.0.1", Authorization: "Bearer " + bearer,
      Accept: "application/json, text/event-stream", "Content-Type": "application/json",
      ...(transport ? { "Mcp-Session-Id": transport } : {}),
      ...(text ? { "Content-Length": String(Buffer.byteLength(text)) } : {}),
    },
  }, response => {
    const chunks: Buffer[] = [];
    response.on("data", (chunk: Buffer) => chunks.push(chunk));
    response.once("error", error => result.resolve({ status: response.statusCode ?? 0, error }));
    response.once("end", () => {
      const value = Buffer.concat(chunks).toString("utf8");
      const session = response.headers["mcp-session-id"];
      result.resolve({
        status: response.statusCode ?? 0,
        ...(typeof session === "string" ? { session } : {}),
        ...(value ? { body: JSON.parse(value) as Record<string, unknown> } : {}),
      });
    });
  });
  sockets.add(request);
  request.once("error", error => result.resolve({ status: 0, error }));
  request.once("close", () => { sockets.delete(request); closed.resolve(); });
  request.end(text);
  return { result: result.promise, closed: closed.promise, destroy: () => request.destroy() };
}
async function transport(bearer = token): Promise<string> {
  const reply = await rpc({
    jsonrpc: "2.0", id: ++sequence, method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "cancellation-fixture", version: "1" } },
  }, undefined, bearer).result;
  expect(reply.status).toBe(200);
  expect(reply.session).toBeTypeOf("string");
  return reply.session!;
}
function call(transportId: string, label: string, host?: string, wait = true, bearer = token, throwOnAbort = false) {
  const id = ++sequence;
  const request = rpc({
    jsonrpc: "2.0", id, method: "tools/call",
    params: { name: "fixture.wait", arguments: { label, wait, throwOnAbort }, ...(host ? { _meta: meta(host) } : {}) },
  }, transportId, bearer);
  return { ...request, id };
}
function value(reply: HttpReply): Record<string, unknown> {
  const result = reply.body?.result as { structuredContent?: { result?: Record<string, unknown> } } | undefined;
  return result?.structuredContent?.result ?? {};
}

describe("MCP invocation cancellation over real HTTP", () => {
  it("supplies a live signal and leaves it live when an ordinary HTTP request finishes", async () => {
    const current = await transport();
    const request = call(current, "normal", undefined, false);
    const invocation = await started("normal");
    const reply = await request.result;
    await request.closed;
    expect(reply.status).toBe(200);
    expect(value(reply)).toEqual({ label: "normal", principalId: "owner", sessionId: current, cancelled: false });
    expect(invocation.signal.aborted).toBe(false);
    const next = call(current, "next", undefined, false);
    expect(value(await next.result).cancelled).toBe(false);
  });

  it.each([false, true])("cancels only the requested invocation without consuming queued no-ack coordination (tool throws: %s)", async throwOnAbort => {
    const current = await transport();
    const a = call(current, "a", "A", true, token, throwOnAbort);
    const sibling = call(current, "a-sibling", "A"), b = call(current, "b", "B");
    const [av, siblingValue, bv] = await Promise.all([started("a"), started("a-sibling"), started("b")]);
    const notification = await rpc({
      jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: a.id, reason: "Synthetic client cancellation" },
    }, current).result;
    expect(notification.status).toBe(202);
    await av.aborted;
    await av.completed;
    await rpc({ jsonrpc: "2.0", id: ++sequence, method: "tools/list" }, current).result;
    expect(coordinationReads).toBe(0);
    expect(coordinationPending).toBe(true);
    expect(siblingValue.sessionId).toBe(av.sessionId);
    expect(bv.sessionId).not.toBe(av.sessionId);
    expect(siblingValue.signal.aborted).toBe(false);
    expect(bv.signal.aborted).toBe(false);
    siblingValue.release(); bv.release();
    expect(value(await sibling.result).cancelled).toBe(false);
    expect(value(await b.result).cancelled).toBe(false);
    // The MCP protocol intentionally does not return a cancelled request response.
    a.destroy();
  });

  it("aborts a deleted physical session without cancelling another transport", async () => {
    const first = await transport(), second = await transport();
    const a = call(first, "physical-a"), b = call(second, "physical-b");
    const [av, bv] = await Promise.all([started("physical-a"), started("physical-b")]);
    expect((await rpc(undefined, first, token, "DELETE").result).status).toBe(200);
    await av.aborted;
    await av.completed;
    expect(bv.signal.aborted).toBe(false);
    bv.release();
    expect(value(await b.result).cancelled).toBe(false);
    a.destroy();
  });

  it("revokes a shared logical epoch across transports while isolating another conversation and principal", async () => {
    const first = await transport(), second = await transport(), foreign = await transport(foreignToken);
    await call(first, "bind-a", "A", false).result;
    const a = call(second, "shared-a", "A"), b = call(second, "shared-b", "B");
    const other = call(foreign, "foreign-a", "A", true, foreignToken);
    const [av, bv, foreignValue] = await Promise.all([started("shared-a"), started("shared-b"), started("foreign-a")]);
    expect((await rpc(undefined, first, token, "DELETE").result).status).toBe(200);
    await av.aborted;
    await av.completed;
    expect(value(await a.result).cancelled).toBe(true);
    expect(bv.signal.aborted).toBe(false);
    expect(foreignValue.signal.aborted).toBe(false);
    bv.release(); foreignValue.release();
    expect(value(await b.result).cancelled).toBe(false);
    expect(value(await other.result).cancelled).toBe(false);
    const next = call(second, "new-epoch", "A", false);
    const nextValue = await started("new-epoch");
    expect(nextValue.sessionId).not.toBe(av.sessionId);
    expect(value(await next.result).cancelled).toBe(false);
  });

  it("cancels outstanding tools when the gateway shuts down", async () => {
    const current = await transport();
    const request = call(current, "shutdown", "A");
    const invocation = await started("shutdown");
    await gateway.close();
    await invocation.aborted;
    await invocation.completed;
    expect(invocation.signal.aborted).toBe(true);
    request.destroy();
  });

  it("does not wait for the global operator inbox when completing a tool", async () => {
    const current = await transport();
    operatorHold = { started: deferred<void>(), release: deferred<void>() };
    const reply = await call(current, "scoped-completion", "A", false).result;
    expect(value(reply).cancelled).toBe(false);
    expect(operatorReads).toBe(0);
    expect(coordinationReads).toBe(1);
    expect(coordinationPending).toBe(false);
  });

  it("does not start a tool cancelled while asynchronous normalization was pending", async () => {
    normalization = { label: "normalized", started: deferred<void>(), release: deferred<void>() };
    const current = await transport();
    const request = call(current, "normalized", "A");
    await normalization.started.promise;
    expect((await rpc({
      jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: request.id },
    }, current).result).status).toBe(202);
    normalization.release.resolve();
    await call(current, "normal-after-cancel", "A", false).result;
    expect(entered.has("normalized")).toBe(false);
    request.destroy();
  });
});
