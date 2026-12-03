import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import express from "express";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export async function localMcpServer(
  onCall: (name: string, sessionId: string, signal: AbortSignal) => Promise<CallToolResult>,
) {
  let token = randomUUID() + randomUUID();
  const sessions = new Map<string, { server: Server; transport: StreamableHTTPServerTransport }>();
  const requests: { method: string; sessionId: string | undefined; body: unknown }[] = [];
  let droppedCalls = 0;
  let stopped = false;
  const app = express();
  app.use(express.json());
  app.use((request, response, next) => {
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.status(401).send("credential intentionally withheld");
      return;
    }
    next();
  });
  app.get("/v1/manifest", (_request, response) => response.json({ schemaVersion: "scr.tools/v1" }));
  app.all("/mcp", async (request, response) => {
    const sessionId = request.headers["mcp-session-id"] as string | undefined;
    requests.push({ method: request.method, sessionId, body: request.body });
    if (request.method === "POST" && request.body?.method === "tools/call" && request.body.params?.name === "drop") {
      droppedCalls++;
      request.socket.destroy();
      return;
    }
    let entry = sessionId === undefined ? undefined : sessions.get(sessionId);
    if (entry === undefined) {
      if (sessionId !== undefined || request.method !== "POST") {
        response.status(404).json({ error: "No session" });
        return;
      }
      const server = new Server({ name: "isolated-sovereign-fixture", version: "1.0.0" }, {
        capabilities: { tools: { listChanged: true }, logging: {} },
        instructions: "Fixture instructions preserved by the bridge.",
      });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: randomUUID, enableJsonResponse: true,
        onsessioninitialized: (id) => { sessions.set(id, { server, transport }); },
      });
      server.setRequestHandler(ListToolsRequestSchema, () => ({
        tools: [{ name: "echo", description: "Isolated test fixture", inputSchema: { type: "object" as const } }],
      }));
      server.setRequestHandler(CallToolRequestSchema, (message, extra) =>
        onCall(message.params.name, transport.sessionId!, extra.signal));
      await server.connect(transport as unknown as Transport);
      entry = { server, transport };
    }
    try { await entry.transport.handleRequest(request, response, request.body); }
    catch { if (!response.headersSent) response.status(500).end(); }
  });
  const http = createServer(app);
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const address = http.address();
  if (address === null || typeof address === "string") throw new Error("No fixture listener");
  const connection = () => ({
    schemaVersion: "scr.connection/v1" as const, name: "sovereign-code-runtime" as const,
    transport: { type: "streamable-http" as const, url: `http://127.0.0.1:${address.port}/mcp`,
      headers: { Authorization: `Bearer ${token}` } },
  });
  return {
    connection, requests, sessions, droppedCalls: () => droppedCalls,
    rotate: () => { token = randomUUID() + randomUUID(); },
    async notify() {
      await Promise.all([...sessions.values()].map(({ server }) =>
        server.notification({ method: "notifications/message", params: { level: "info", data: { progress: 1 } } })));
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      await Promise.all([...sessions.values()].map(({ transport }) => transport.close()));
      sessions.clear();
      http.closeAllConnections();
      await new Promise<void>((resolve, reject) => http.close((error) => error ? reject(error) : resolve()));
    },
  };
}
