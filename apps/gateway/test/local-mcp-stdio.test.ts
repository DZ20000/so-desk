import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { JSONRPCMessage, JSONRPCRequest, CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { startLocalMcpBridge } from "../src/local-mcp-stdio.js";
import { localMcpServer } from "./fixtures/local-mcp-server.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const result: CallToolResult = {
  content: [
    { type: "text", text: "primary\\n<>&`日本語`" },
    { type: "text", text: "SOVEREIGN_TASK_INBOX\\nsecond block" },
    { type: "image", mimeType: "image/png", data: "aGVsbG8=" },
  ],
  structuredContent: { schemaVersion: "scr.mcp-tool-result/v2", result: { ok: true }, operatorInbox: { marker: "exact" } },
};
const initialParams = {
  protocolVersion: "2025-06-18", capabilities: { roots: { listChanged: true } },
  clientInfo: { name: "claude-code", version: "isolated-test", title: "Original client" },
};

async function harness(read: Parameters<typeof startLocalMcpBridge>[1]) {
  const input = new PassThrough(), output = new PassThrough();
  const messages: JSONRPCMessage[] = [];
  let buffer = "";
  output.setEncoding("utf8").on("data", (text: string) => {
    buffer += text;
    while (buffer.includes("\n")) {
      const index = buffer.indexOf("\n");
      messages.push(JSON.parse(buffer.slice(0, index)) as JSONRPCMessage);
      buffer = buffer.slice(index + 1);
    }
  });
  const bridge = await startLocalMcpBridge(new StdioServerTransport(input, output), read);
  cleanup.push(async () => { await bridge.close(); input.destroy(); output.destroy(); });
  const send = (message: JSONRPCMessage) => { input.write(JSON.stringify(message) + "\n"); };
  const reply = async (id: JSONRPCRequest["id"]) => {
    await expect.poll(() => messages.find((message) => "id" in message && message.id === id && !("method" in message)),
      { timeout: 5_000 }).toBeDefined();
    return messages.find((message) => "id" in message && message.id === id && !("method" in message))!;
  };
  const request = async (id: JSONRPCRequest["id"], method: string, params: Record<string, unknown> = {}) => {
    send({ jsonrpc: "2.0", id, method, params });
    return await reply(id);
  };
  return {
    messages, send, reply, request,
    async initialize(name = initialParams.clientInfo.name) {
      const response = await request("init", "initialize", { ...initialParams, clientInfo: { ...initialParams.clientInfo, name } });
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      return response;
    },
  };
}

describe("local MCP stdio bridge", () => {
  it("preserves initialize identity, complete result blocks, structured data, notifications and request ids", async () => {
    const server = await localMcpServer(async () => result);
    cleanup.push(server.stop);
    const client = await harness(async () => server.connection());
    expect(await client.initialize()).toMatchObject({
      id: "init", result: { serverInfo: { name: "isolated-sovereign-fixture" }, instructions: "Fixture instructions preserved by the bridge." },
    });
    expect(server.requests.find((entry) => entry.method === "POST")?.body).toEqual({
      jsonrpc: "2.0", id: "init", method: "initialize", params: initialParams,
    });
    const [first, second] = await Promise.all([
      client.request("text-id", "tools/call", { name: "echo" }),
      client.request(42, "tools/call", { name: "echo" }),
    ]);
    expect(first).toEqual({ jsonrpc: "2.0", id: "text-id", result });
    expect(second).toEqual({ jsonrpc: "2.0", id: 42, result });
    await expect.poll(() => server.requests.some((entry) => entry.method === "GET")).toBe(true);
    await server.notify();
    await expect.poll(() => client.messages.some((message) => "method" in message && message.method === "notifications/message")).toBe(true);
    client.send({ jsonrpc: "2.0", method: "notifications/roots/list_changed" });
    await expect.poll(() => server.requests.some((entry) =>
      (entry.body as { method?: string } | undefined)?.method === "notifications/roots/list_changed")).toBe(true);
  });

  it("keeps simultaneous server and client request ids in their separate directions", async () => {
    const server = await localMcpServer(async () => result);
    cleanup.push(server.stop);
    const client = await harness(async () => server.connection());
    await client.initialize();
    await expect.poll(() => server.requests.some((entry) => entry.method === "GET")).toBe(true);
    const roots = [...server.sessions.values()][0]!.server.listRoots();
    await expect.poll(() => client.messages.find((message) => "method" in message && message.method === "roots/list")).toBeDefined();
    const request = client.messages.find((message) => "method" in message && message.method === "roots/list") as JSONRPCRequest;
    client.send({ jsonrpc: "2.0", id: request.id, method: "tools/call", params: { name: "echo" } });
    client.send({ jsonrpc: "2.0", id: request.id, result: { roots: [{ uri: "file:///isolated", name: "Fixture root" }] } });
    expect(await roots).toEqual({ roots: [{ uri: "file:///isolated", name: "Fixture root" }] });
    expect(await client.reply(request.id)).toEqual({ jsonrpc: "2.0", id: request.id, result });
    const abort = new AbortController();
    const cancelled = [...server.sessions.values()][0]!.server.listRoots(undefined, { signal: abort.signal });
    const rejection = expect(cancelled).rejects.toThrow("fixture cancelled");
    await expect.poll(() => client.messages.filter((message) => "method" in message && message.method === "roots/list").length).toBe(2);
    const second = client.messages.filter((message) => "method" in message && message.method === "roots/list")[1] as JSONRPCRequest;
    abort.abort(new Error("fixture cancelled"));
    await rejection;
    await expect.poll(() => client.messages.find((message) =>
      "method" in message && message.method === "notifications/cancelled" && message.params?.requestId === second.id)).toBeDefined();
  });

  it("discovers a restarted Gateway with a new port and token and retains the original client identity", async () => {
    let server = await localMcpServer(async () => result);
    cleanup.push(server.stop);
    let reads = 0;
    const client = await harness(async () => { reads++; return server.connection(); });
    await client.initialize();
    await client.request(1, "tools/list");
    const oldUrl = server.connection().transport.url;
    await server.stop();
    server = await localMcpServer(async () => result);
    cleanup.unshift(server.stop);
    expect(server.connection().transport.url).not.toBe(oldUrl);
    expect(await client.request(2, "tools/list")).toHaveProperty("result.tools");
    expect(reads).toBe(2);
    expect(server.requests.find((entry) => entry.method === "POST")?.body).toEqual({
      jsonrpc: "2.0", id: "init", method: "initialize", params: initialParams,
    });
    expect(client.messages.filter((message) => "id" in message && message.id === "init")).toHaveLength(1);
  });

  it("refreshes the protected connection after credential rotation without sharing the old MCP session", async () => {
    const server = await localMcpServer(async () => result);
    cleanup.push(server.stop);
    let reads = 0;
    const client = await harness(async () => { reads++; return server.connection(); });
    await client.initialize();
    await client.request(1, "tools/list");
    const oldSession = [...server.sessions.keys()][0];
    server.rotate();
    expect(await client.request(2, "tools/call", { name: "echo" })).toEqual({ jsonrpc: "2.0", id: 2, result });
    expect(reads).toBe(2);
    const calls = server.requests.filter((entry) => (entry.body as { method?: string })?.method === "tools/call");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.sessionId).not.toBe(oldSession);
  });

  it("does not replay a request after the backend accepted it and the connection failed", async () => {
    const server = await localMcpServer(async () => result);
    cleanup.push(server.stop);
    const client = await harness(async () => server.connection());
    await client.initialize();
    expect(await client.request("uncertain", "tools/call", { name: "drop" })).toMatchObject({
      error: { code: -32000, message: expect.stringContaining("not replayed") },
    });
    expect(server.droppedCalls()).toBe(1);
    await expect.poll(() => server.requests.some((entry) => entry.method === "DELETE")).toBe(true);
    expect(await client.request("next", "tools/list")).toHaveProperty("result.tools");
    expect(server.droppedCalls()).toBe(1);
    expect(client.messages.filter((message) => "id" in message && message.id === "uncertain")).toHaveLength(1);
  });

  it("keeps two stdio conversations separate and sends cancellation to the matching request only", async () => {
    const running = new Map<string, { aborted: boolean; finish: () => void }>();
    const server = await localMcpServer(async (_name, sessionId, signal) => {
      await new Promise<void>((resolve) => {
        const state = { aborted: false, finish: resolve };
        running.set(sessionId, state);
        signal.addEventListener("abort", () => { state.aborted = true; resolve(); }, { once: true });
      });
      return { content: [{ type: "text", text: sessionId }], structuredContent: { sessionId } };
    });
    cleanup.push(server.stop);
    const first = await harness(async () => server.connection());
    const second = await harness(async () => server.connection());
    await first.initialize("claude-code");
    await second.initialize("codex");
    first.send({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "echo" } });
    second.send({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "echo" } });
    await expect.poll(() => running.size).toBe(2);
    const callIds = server.requests.filter((entry) => (entry.body as { method?: string })?.method === "tools/call").map((entry) => entry.sessionId!);
    expect(new Set(callIds).size).toBe(2);
    first.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 7, reason: "user cancelled" } });
    await expect.poll(() => [...running.values()].filter((state) => state.aborted).length).toBe(1);
    const survivor = [...running.entries()].find(([, state]) => !state.aborted)!;
    survivor[1].finish();
    expect(await second.reply(7)).toMatchObject({ result: { structuredContent: { sessionId: survivor[0] } } });
    const cancellation = server.requests.find((entry) => (entry.body as { method?: string })?.method === "notifications/cancelled");
    expect(cancellation?.sessionId).not.toBe(survivor[0]);
    expect(cancellation?.body).toEqual({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 7, reason: "user cancelled" } });
    await server.stop();
    expect(await first.request("after-stop", "tools/list")).toHaveProperty("error");
    expect(first.messages.filter((message) => "id" in message && message.id === 7 && "error" in message)).toHaveLength(0);
  });

  it("does not dispatch a request cancelled while a reconnect was still discovering its connection", async () => {
    let server = await localMcpServer(async () => result);
    cleanup.push(server.stop);
    let release: (() => void) | undefined;
    let reads = 0, block = false;
    const client = await harness(async () => {
      reads++;
      if (block) await new Promise<void>((resolve) => { release = resolve; });
      return server.connection();
    });
    await client.initialize();
    await server.stop();
    let calls = 0;
    server = await localMcpServer(async () => { calls++; return result; });
    cleanup.unshift(server.stop);
    block = true;
    client.send({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "echo" } });
    await expect.poll(() => reads).toBe(2);
    client.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 9 } });
    release!();
    await expect.poll(() => server.requests.some((entry) =>
      (entry.body as { method?: string } | undefined)?.method === "notifications/initialized")).toBe(true);
    await client.request(10, "tools/list");
    expect(calls).toBe(0);
  });

  it("reports unavailable pairing without exposing a credential or a connection address", async () => {
    const client = await harness(async () => null);
    expect(await client.initialize()).toMatchObject({ error: { code: -32000 } });
    expect(JSON.stringify(client.messages)).not.toMatch(/Bearer|127\.0\.0\.1|Authorization/u);
  });
});
