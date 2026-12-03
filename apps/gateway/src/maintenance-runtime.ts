import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { assertGatewayBearerToken } from "./bearer-token.js";
import { serializeResult, structuredToolResult, TOOL_RESULT_OUTPUT_SCHEMA } from "./mcp-tool-result.js";

export interface MaintenanceService {
  status(transactionId: string): unknown;
  request(action: "abort" | "rollback", input: unknown): Promise<unknown>;
  recordProgress(input: unknown): Promise<unknown>;
  releaseConnection(input: unknown): Promise<unknown>;
  recoverConnection(input: unknown): Promise<unknown>;
}
export interface MaintenanceGatewayOptions {
  readonly service: MaintenanceService;
  readonly transactionId: string;
  readonly bearerToken: string;
  readonly workerBearerToken: string;
  readonly port?: number;
}
export interface MaintenanceGateway {
  readonly endpoint: string;
  readonly workerEndpoint: string;
  close(): Promise<void>;
}
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const MAX_BODY_BYTES = 16_384;
const identifier = { type: "string", pattern: UUID.source };
const statusInput = { type: "object" as const, additionalProperties: false, properties: { transactionId: identifier }, required: ["transactionId"] };
const commandInput = { type: "object" as const, additionalProperties: false, properties: { transactionId: identifier, expectedRevision: { type: "integer", minimum: 1 }, requestId: identifier }, required: ["transactionId", "expectedRevision", "requestId"] };
const continuationInstructions = "Keep the current turn open during maintenance: do not send a final reply or handoff, start a new Chat/prompt, or ask the user to send a recovery message. Wait passively about 20 seconds between checks (use an available wait/sleep tool; do not busy-poll), then call system.info with {} on this same SO connection. This read-only compatibility call returns maintenance status even with a cached normal-runtime catalog. Repeat passive waits and checks while normalRuntimeAvailable is false; when normal SO tools return, resume the same Task/run automatically. If the transport session expired, reconnect the same SO connection without starting a new Chat. A maintenance-blocked call was not dispatched; only retry an original read-only call directly. For any earlier paid or mutating call with an uncertain outcome, inspect its existing receipt/status before deciding whether to retry. Do not request abort or rollback automatically.";
function digest(value: string): Buffer { return createHash("sha256").update(value).digest(); }
function authorized(request: IncomingMessage, expected: Buffer): boolean {
  const header = request.headers.authorization;
  if (typeof header !== "string" || header.length > 1100) return false;
  const token = /^Bearer ([^\s]+)$/u.exec(header)?.[1];
  return token !== undefined && timingSafeEqual(digest(token), expected);
}
function safeError(error: unknown): { readonly code: string; readonly message: string } {
  if (error instanceof Error && error.name === "MaintenanceError") {
    const code = (error as Error & { code?: unknown }).code;
    if (typeof code === "string" && /^[A-Z_]{1,64}$/u.test(code)) return { code, message: error.message };
  }
  return { code: "MAINTENANCE_FAILED", message: "The maintenance request could not be completed. The persisted transaction remains available for review." };
}
function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  response.end(JSON.stringify(value));
}
function statusArguments(value: unknown): string {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid status input.");
  const input = value as Record<string, unknown>;
  if (Object.keys(input).length !== 1 || typeof input.transactionId !== "string" || !UUID.test(input.transactionId)) throw new Error("Invalid status input.");
  return input.transactionId;
}
async function body(request: IncomingMessage): Promise<unknown> {
  const declared = request.headers["content-length"];
  if (declared !== undefined && (!/^\d+$/u.test(declared) || Number(declared) > MAX_BODY_BYTES)) throw new Error("Body is too large.");
  const chunks: Buffer[] = []; let bytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    bytes += buffer.length;
    if (bytes > MAX_BODY_BYTES) throw new Error("Body is too large.");
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}
function mcp(service: MaintenanceService, transactionId: string): McpServer {
  const server = new McpServer({ name: "sovereign-maintenance", version: "0.1.8" }, {
    instructions: "This independent maintenance host owns one locally authorized upgrade transaction. Use upgrade.status to inspect durable progress. upgrade.abort and upgrade.rollback only queue a typed request for the fixed local worker and require the latest revision. A queued request is not a completed abort or rollback. No shell, file, process, credential or arbitrary URL tool is available. Connector readiness does not prove that Chat continuity has been tested. " + continuationInstructions,
  });
  server.server.registerCapabilities({ tools: {} });
  server.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [
    ...(["capabilities.snapshot", "capabilities.read", "system.info"] as const).map(name => ({ name, title: "Maintenance connection status", description: "Read-only compatibility entry. Explicitly reports maintenance mode, the fixed transaction and independent host; normal runtime capabilities are unavailable. Keep this turn open and wait passively before checking this same connection again.", inputSchema: { type: "object" as const, additionalProperties: false, properties: {}, required: [] }, outputSchema: TOOL_RESULT_OUTPUT_SCHEMA,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } })),
    { name: "upgrade.status", title: "Upgrade status", description: "Read the fixed upgrade transaction, independent host identity and durable recovery state.", inputSchema: statusInput, outputSchema: TOOL_RESULT_OUTPUT_SCHEMA,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
    ...(["abort", "rollback"] as const).map(action => ({
      name: "upgrade." + action, title: action === "abort" ? "Abort fixed upgrade" : "Request fixed rollback",
      description: action === "abort" ? "Persist an abort request before this transaction crosses its stop boundary. The local worker must confirm the outcome."
        : "Persist a rollback request for this transaction's previously pinned release. This does not execute arbitrary commands or report rollback as complete.",
      inputSchema: commandInput, outputSchema: TOOL_RESULT_OUTPUT_SCHEMA,
      annotations: { readOnlyHint: false, destructiveHint: action === "rollback", idempotentHint: true, openWorldHint: false },
    })),
  ] }));
  server.server.setRequestHandler(CallToolRequestSchema, async request => {
    try {
      const input = request.params.arguments ?? {};
      let result: unknown;
      if (["capabilities.snapshot", "capabilities.read", "system.info"].includes(request.params.name)) {
        if (input === null || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 0) throw new Error("The maintenance compatibility read accepts no parameters.");
        result = { schemaVersion: "scr.maintenance-capabilities/v1", mode: "maintenance", normalRuntimeAvailable: false,
          availableTools: ["capabilities.snapshot", "capabilities.read", "system.info", "upgrade.status", "upgrade.abort", "upgrade.rollback"], transaction: service.status(transactionId), continuationInstructions };
      } else if (request.params.name === "upgrade.status") result = service.status(statusArguments(input));
      else if (request.params.name === "upgrade.abort") result = await service.request("abort", input);
      else if (request.params.name === "upgrade.rollback") result = await service.request("rollback", input);
      else {
        const blocked = { mode: "maintenance", normalRuntimeAvailable: false, execution: "blocked-before-dispatch", continuationInstructions };
        return { isError: true, content: [{ type: "text", text: "This host exposes only maintenance status and fixed-transaction abort or rollback; normal runtime tools are unavailable. " + continuationInstructions }], structuredContent: structuredToolResult(blocked) };
      }
      return { content: [{ type: "text", text: serializeResult(result) }, { type: "text", text: continuationInstructions }], structuredContent: structuredToolResult(result) };
    } catch (error) {
      const result = { error: safeError(error) };
      return { isError: true, content: [{ type: "text", text: serializeResult(result) }], structuredContent: structuredToolResult(result) };
    }
  });
  return server;
}
/** Stateless SDK transport keeps remote sessions separate from the desktop's transport and lifecycle. */
export async function startMaintenanceGateway(options: MaintenanceGatewayOptions): Promise<MaintenanceGateway> {
  if (!UUID.test(options.transactionId)) throw new Error("The fixed maintenance transaction ID is invalid.");
  assertGatewayBearerToken(options.bearerToken); assertGatewayBearerToken(options.workerBearerToken);
  const publicDigest = digest(options.bearerToken), workerDigest = digest(options.workerBearerToken);
  if (timingSafeEqual(publicDigest, workerDigest)) throw new Error("Maintenance remote and local worker credentials must differ.");
  const transports = new Set<{ transport: StreamableHTTPServerTransport; server: McpServer }>();
  let port = 0;
  const http = createServer((request, response) => {
    void (async () => {
      const peer = request.socket.remoteAddress;
      if (peer !== "127.0.0.1" && peer !== "::ffff:127.0.0.1" && peer !== "::1") { json(response, 403, { error: "Loopback only." }); return; }
      if (!["127.0.0.1:" + port, "localhost:" + port].includes(request.headers.host ?? "") || request.headers.origin !== undefined) {
        json(response, 403, { error: "Host or origin is not permitted." }); return;
      }
      const worker = request.url === "/worker";
      if (request.url !== "/mcp" && !worker) { json(response, 404, { error: "Not found." }); return; }
      if (!authorized(request, worker ? workerDigest : publicDigest)) {
        response.setHeader("WWW-Authenticate", 'Bearer realm="sovereign-maintenance"');
        json(response, 401, { error: "Authentication required." }); return;
      }
      if (request.method !== "POST") { response.setHeader("Allow", "POST"); json(response, 405, { error: "Method not supported." }); return; }
      if (!(request.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) { json(response, 415, { error: "JSON required." }); return; }
      const value = await body(request);
      if (worker) {
        const input = value as Record<string, unknown>;
        if (input === null || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 2 ||
            !Object.hasOwn(input, "method") || !Object.hasOwn(input, "input") || !["status", "progress", "abort", "release-connection", "recover-connection"].includes(String(input.method))) {
          json(response, 400, { error: "Invalid fixed-worker request." }); return;
        }
        if (input.method === "abort") {
          await options.service.request("abort", input.input);
          json(response, 200, options.service.status(options.transactionId)); return;
        }
        const result = input.method === "status" ? options.service.status(statusArguments(input.input)) : input.method === "release-connection"
          ? await options.service.releaseConnection(input.input) : input.method === "recover-connection"
            ? await options.service.recoverConnection(input.input) : await options.service.recordProgress(input.input);
        json(response, 200, result); return;
      }
      const server = mcp(options.service, options.transactionId);
      const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
      const entry = { transport, server }; transports.add(entry);
      response.once("close", () => { transports.delete(entry); void Promise.allSettled([transport.close(), server.close()]); });
      await server.connect(transport as unknown as Transport);
      await transport.handleRequest(request, response, value);
    })().catch(error => { if (!response.headersSent) json(response, 400, { error: safeError(error) }); else response.end(); });
  });
  http.requestTimeout = 15_000; http.headersTimeout = 10_000; http.keepAliveTimeout = 5_000; http.maxConnections = 64;
  await new Promise<void>((resolveListen, reject) => {
    http.once("error", reject);
    http.listen(options.port ?? 0, "127.0.0.1", () => { port = (http.address() as AddressInfo).port; resolveListen(); });
  });
  return { endpoint: "http://127.0.0.1:" + port + "/mcp", workerEndpoint: "http://127.0.0.1:" + port + "/worker",
    async close() {
      await Promise.allSettled([...transports].flatMap(entry => [entry.transport.close(), entry.server.close()]));
      await new Promise<void>((resolveClose, reject) => { http.close(error => error ? reject(error) : resolveClose()); http.closeAllConnections(); });
    } };
}
