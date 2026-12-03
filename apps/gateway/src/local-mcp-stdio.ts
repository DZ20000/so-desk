import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  InitializeResultSchema, isJSONRPCRequest, isJSONRPCResultResponse,
  isJSONRPCErrorResponse, type JSONRPCMessage, type JSONRPCRequest,
} from "@modelcontextprotocol/sdk/types.js";
import { readRegisteredGeminiConnection } from "./gemini-local-connection.js";

type Connection = NonNullable<Awaited<ReturnType<typeof readRegisteredGeminiConnection>>>;
type RequestId = JSONRPCRequest["id"];
interface Session {
  readonly transport: StreamableHTTPClientTransport;
  readonly connection: Connection;
  readonly pending: Map<RequestId, JSONRPCRequest>;
  readonly serverRequests: Set<RequestId>;
  failed: boolean;
  closing?: Promise<void>;
  handshake?: { id: RequestId; resolve: () => void; reject: (error: Error) => void };
}
const unavailable = "Sovereign local connection is unavailable. Start Sovereign and check its local pairing.";
const interrupted = "Sovereign disconnected before this request completed; its outcome is unknown. The request was not replayed.";

// The transports relay complete MCP messages, including client identity, images and notifications.
// No tool, permission, principal or Task ownership is synthesized by this adapter.
export async function startLocalMcpBridge(
  downstream: Transport,
  readConnection: (signal: AbortSignal) => Promise<Connection | null> =
    (signal) => readRegisteredGeminiConnection(process.env, signal),
): Promise<{ close: () => Promise<void> }> {
  let active: Session | undefined;
  let connecting: Promise<Session> | undefined;
  let initialize: JSONRPCRequest | undefined;
  let listChanged = false;
  let closed = false;
  const sessions = new Set<Session>();
  const waiting = new Map<RequestId, { cancelled: boolean }>();

  const replyError = (id: RequestId, message: string) =>
    downstream.send({ jsonrpc: "2.0", id, error: { code: -32000, message } });

  function fail(session: Session): void {
    if (session.failed) return;
    session.failed = true;
    session.handshake?.reject(new Error(unavailable));
    for (const id of session.pending.keys()) {
      void replyError(id, interrupted).catch(() => close());
    }
    session.pending.clear();
    session.serverRequests.clear();
    void closeSession(session);
  }

  function closeSession(session: Session): Promise<void> {
    if (session.closing !== undefined) return session.closing;
    session.failed = true;
    session.closing = (async () => {
      const deadline = setTimeout(() => { void session.transport.close(); }, 1_000);
      try { await session.transport.terminateSession(); }
      catch { /* Best effort: an unavailable Gateway expires its abandoned session. */ }
      finally {
        clearTimeout(deadline);
        await session.transport.close();
        sessions.delete(session);
      }
    })();
    return session.closing;
  }

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    await Promise.all([...sessions].map(async (session) => {
      session.handshake?.reject(new Error(unavailable));
      await closeSession(session);
    }));
    await downstream.close();
  }

  function receive(session: Session, message: JSONRPCMessage): void {
    if (closed || session.failed) return;
    if (isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)) {
      const id = message.id;
      const handshake = session.handshake;
      if (handshake !== undefined && handshake.id === id) {
        if (isJSONRPCErrorResponse(message)) handshake.reject(new Error(unavailable));
        else {
          const result = InitializeResultSchema.parse(message.result);
          session.transport.setProtocolVersion(result.protocolVersion);
          handshake.resolve();
        }
        return;
      }
      const request = id === undefined ? undefined : session.pending.get(id);
      if (id !== undefined) session.pending.delete(id);
      if (request?.method === "initialize" && isJSONRPCResultResponse(message)) {
        const result = InitializeResultSchema.parse(message.result);
        session.transport.setProtocolVersion(result.protocolVersion);
        initialize = request;
        listChanged = result.capabilities.tools?.listChanged === true;
      }
    } else if (isJSONRPCRequest(message)) session.serverRequests.add(message.id);
    else if (message.method === "notifications/cancelled") {
      session.serverRequests.delete(message.params?.requestId as RequestId);
    }
    void downstream.send(message).catch(() => close());
  }

  async function open(): Promise<Session> {
    const connection = await readConnection(AbortSignal.timeout(8_000));
    if (connection === null || closed) throw new Error(unavailable);
    const transport = new StreamableHTTPClientTransport(new URL(connection.transport.url), {
      requestInit: { headers: connection.transport.headers },
      // Recovery creates a new session before a new request; it never resends a POST.
      reconnectionOptions: { initialReconnectionDelay: 1_000, maxReconnectionDelay: 1_000, reconnectionDelayGrowFactor: 1, maxRetries: 0 },
    });
    const session: Session = { transport, connection, pending: new Map(), serverRequests: new Set(), failed: false };
    sessions.add(session);
    transport.onmessage = (message) => {
      try { receive(session, message); } catch { fail(session); }
    };
    transport.onerror = () => fail(session);
    transport.onclose = () => { if (!closed) fail(session); };
    await transport.start();
    if (initialize !== undefined) {
      const initialized = initialize;
      const ready = new Promise<void>((resolve, reject) => {
        session.handshake = { id: initialized.id, resolve, reject };
      });
      // Observe rejection immediately, even when send fails before the reply arrives.
      void ready.catch(() => undefined);
      const deadline = setTimeout(() => fail(session), 10_000);
      try {
        await transport.send(initialized);
        await ready;
        delete session.handshake;
        await transport.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      } catch {
        fail(session);
        throw new Error(unavailable);
      } finally { clearTimeout(deadline); }
    }
    if (closed || session.failed) {
      await transport.close();
      throw new Error(unavailable);
    }
    active = session;
    if (initialize !== undefined && listChanged) {
      await downstream.send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    }
    return session;
  }

  async function available(session: Session): Promise<boolean> {
    try {
      const response = await fetch(new URL("/v1/manifest", session.connection.transport.url), {
        headers: session.connection.transport.headers, redirect: "error", signal: AbortSignal.timeout(2_000),
      });
      await response.body?.cancel();
      return response.ok && !session.failed;
    } catch { return false; }
  }

  async function current(): Promise<Session> {
    if (closed) throw new Error(unavailable);
    if (connecting !== undefined) return connecting;
    if (active !== undefined && !active.failed && await available(active)) return active;
    if (connecting !== undefined) return connecting;
    if (active !== undefined) fail(active);
    connecting = open();
    try { return await connecting; }
    finally { connecting = undefined; }
  }

  async function forward(message: JSONRPCMessage): Promise<void> {
    let session: Session | undefined;
    let queued: { cancelled: boolean } | undefined;
    let tracked = false;
    try {
      if (isJSONRPCRequest(message)) {
        queued = { cancelled: false };
        waiting.set(message.id, queued);
        session = await current();
        if (queued.cancelled || closed) return;
        waiting.delete(message.id);
        if (session.failed) throw new Error(unavailable);
        session.pending.set(message.id, message);
        tracked = true;
      } else if (isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)) {
        const id = message.id;
        session = id === undefined ? active : [...sessions].find((entry) => entry.serverRequests.has(id));
        if (id !== undefined) session?.serverRequests.delete(id);
      } else {
        const cancelledId = message.method === "notifications/cancelled" ? message.params?.requestId as RequestId : undefined;
        const pending = cancelledId === undefined ? undefined : waiting.get(cancelledId);
        if (pending !== undefined) { pending.cancelled = true; return; }
        session = [...sessions].find((entry) => entry.pending.has(cancelledId as RequestId)) ?? active;
        if (cancelledId !== undefined) session?.pending.delete(cancelledId);
      }
      if (session === undefined || session.failed || closed) throw new Error(unavailable);
      await session.transport.send(message);
    } catch {
      if (session !== undefined) fail(session);
      if (isJSONRPCRequest(message) && !tracked && !queued?.cancelled && !closed) {
        await replyError(message.id, unavailable);
      }
    } finally {
      if (isJSONRPCRequest(message)) waiting.delete(message.id);
    }
  }

  downstream.onmessage = (message) => { void forward(message).catch(() => close()); };
  downstream.onerror = () => { void close(); };
  downstream.onclose = () => { void close(); };
  await downstream.start();
  return { close };
}

export async function runLocalMcpStdio(): Promise<void> {
  const bridge = await startLocalMcpBridge(new StdioServerTransport());
  const shutdown = () => { void bridge.close(); };
  process.stdin.once("end", shutdown);
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
