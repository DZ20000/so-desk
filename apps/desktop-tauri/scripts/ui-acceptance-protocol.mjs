import { performance } from "node:perf_hooks";
import { isDeepStrictEqual } from "node:util";

const SCHEMA = "scr.mcp-tool-result/v2";
const INBOX_MARKER = "SOVEREIGN_TASK_INBOX";
const POLL_INTERVAL_MS = 100;

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function assertActive(signal) {
  requireValue(signal?.aborted !== true, "Acceptance was cancelled.");
}

function parseJson(text, message) {
  try { return JSON.parse(text); }
  catch { throw new Error(message); }
}

function parseRpc(text) {
  if (text.trimStart().startsWith("{")) return parseJson(text, "Acceptance MCP response was not valid JSON.");
  const events = text.split(/\r?\n\r?\n/u).map((event) => event.split(/\r?\n/u).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n"));
  for (const event of events.reverse()) {
    if (!event) continue;
    try { const value = JSON.parse(event); if (value.result !== undefined || value.error !== undefined) return value; }
    catch { /* Ignore non-JSON SSE heartbeat events. */ }
  }
  throw new Error("Acceptance MCP response did not contain a result.");
}

/** This client never reads or acknowledges an inbox on its own. */
export async function connectMcp(connection, signal) {
  assertActive(signal);
  requireValue(connection?.target === "local", "Acceptance must use its isolated local Gateway.");
  let bundle, endpoint;
  try { bundle = JSON.parse(connection.serialized); endpoint = new URL(bundle?.transport?.url); }
  catch { throw new Error("Acceptance local connection bundle is invalid."); }
  requireValue(endpoint.protocol === "http:" && ["127.0.0.1", "[::1]", "::1"].includes(endpoint.hostname) && endpoint.port !== "" && !endpoint.username && !endpoint.password, "Acceptance MCP endpoint must be explicit loopback HTTP.");
  const authorization = bundle?.transport?.headers?.Authorization;
  requireValue(typeof authorization === "string" && authorization.length > 0, "Acceptance local bundle omitted authorization.");
  const headers = { Authorization: authorization, Origin: endpoint.origin, Accept: "application/json, text/event-stream", "Content-Type": "application/json" };
  let sequence = 0, sessionId = null;
  async function rpc(method, params, notification = false) {
    assertActive(signal);
    const timeout = AbortSignal.timeout(15_000);
    const response = await fetch(endpoint, {
      method: "POST", redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { ...headers, ...(sessionId === null ? {} : { "Mcp-Session-Id": sessionId }) },
      body: JSON.stringify({ jsonrpc: "2.0", ...(notification ? {} : { id: ++sequence }), method, params }),
    }).catch(() => { throw new Error(`Acceptance MCP transport failed: ${method}.`); });
    requireValue(response.ok, `Acceptance MCP returned HTTP ${response.status}: ${method}.`);
    if (method === "initialize") sessionId = response.headers.get("mcp-session-id");
    if (notification) { await response.body?.cancel(); return null; }
    const text = await response.text();
    requireValue(text.length <= 2 * 1024 * 1024, "Acceptance MCP response exceeded its bound.");
    const message = parseRpc(text);
    requireValue(!message.error, `Acceptance MCP request failed: ${method}.`);
    return message.result;
  }
  async function close() {
    if (sessionId !== null) await fetch(endpoint, { method: "DELETE", redirect: "error", signal: AbortSignal.timeout(5_000), headers: { ...headers, "Mcp-Session-Id": sessionId } }).catch(() => undefined);
    headers.Authorization = "";
  }
  try {
    await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "sovereign-native-ui-acceptance", version: "1.0.0" } });
    requireValue(typeof sessionId === "string" && sessionId.length > 0, "Acceptance MCP initialize omitted its session.");
    await rpc("notifications/initialized", {}, true);
  } catch (error) { await close(); throw error; }
  const toolRaw = async (name, args) => {
    const result = await rpc("tools/call", { name, arguments: args });
    if (result?.isError === true) throw Object.assign(new Error(`Acceptance MCP tool failed: ${name}.`), { code: "ACCEPTANCE_MCP_TOOL_REJECTED" });
    requireValue(result !== null && typeof result === "object", `Acceptance MCP tool omitted data: ${name}.`);
    return result;
  };
  return {
    toolRaw,
    async tool(name, args) {
      const result = await toolRaw(name, args);
      const structured = result.structuredContent;
      if (structured && typeof structured === "object" && "result" in structured) return structured.result;
      const text = result.content?.find((item) => item.type === "text")?.text;
      requireValue(typeof text === "string", `Acceptance MCP tool omitted data: ${name}.`);
      const value = parseJson(text, `Acceptance MCP tool returned invalid data: ${name}.`);
      return value?.schemaVersion === SCHEMA ? value.result : value;
    },
    close,
  };
}

/** Checks the real Gateway's merged text and structured inbox, without receipts. */
export function verifyOperatorInboxEnvelope(raw, expected) {
  const structured = raw?.structuredContent;
  requireValue(raw?.isError !== true && structured?.schemaVersion === SCHEMA && Object.hasOwn(structured, "result"), "Acceptance ordinary tool omitted its structured result.");
  requireValue(Array.isArray(raw.content), "Acceptance ordinary tool omitted its content blocks.");
  const firstText = raw.content?.[0];
  requireValue(firstText?.type === "text" && typeof firstText.text === "string", "Acceptance ordinary tool omitted its primary text result.");
  const [primaryText, noticeText, ...extraNotices] = firstText.text.replace(/\r\n/gu, "\n").split(`\n\n${INBOX_MARKER}\n\n`);
  const primaryResult = parseJson(primaryText, "Acceptance ordinary tool primary result was not valid JSON.");
  requireValue(isDeepStrictEqual(primaryResult, structured.result), "Acceptance ordinary tool result changed between representations.");
  requireValue(raw.content.filter((item) => item.type === "text").length === 1 &&
    typeof noticeText === "string" && extraNotices.length === 0, "Acceptance ordinary tool omitted or duplicated its inbox notice.");
  const notice = `${INBOX_MARKER}\n\n${noticeText.split("\n\nSOVEREIGN_TASK_COORDINATION\n\n")[0]}`;
  const jsonStart = notice.indexOf("\n\n{");
  requireValue(notice.startsWith(`${INBOX_MARKER}\n\n`) && jsonStart > INBOX_MARKER.length, "Acceptance inbox notice framing was invalid.");
  const textInbox = parseJson(notice.slice(jsonStart + 2), "Acceptance inbox notice payload was not valid JSON.");
  const inbox = structured.operatorInbox;
  requireValue(inbox !== null && typeof inbox === "object" && Array.isArray(inbox.entries) && isDeepStrictEqual(inbox, textInbox), "Acceptance inbox representations did not match.");
  const entry = inbox.entries.find((item) => item?.task?.id === expected?.taskId);
  const message = Array.isArray(entry?.pendingUserMessages)
    ? entry.pendingUserMessages.find((item) => item?.id === expected?.id && item.sequence === expected?.sequence) : null;
  requireValue(expected?.role === "user" && Number.isSafeInteger(expected.sequence) && expected.sequence > 0 &&
    message?.taskId === expected.taskId && message.role === "user" && message.content === expected.content &&
    message.acknowledgedAt === null && expected.acknowledgedAt === null,
  "Acceptance ordinary tool did not deliver the exact unacknowledged fixture message.");
  return { taskId: expected.taskId, messageId: expected.id, sequence: expected.sequence,
    structuredInbox: true, textNotice: true, primaryResultPreserved: true, acknowledgesMessage: false };
}

/** Refuse a watermark that could acknowledge any other pending user message. */
export function fixtureAcknowledgementSequence(detail, expected) {
  requireValue(detail?.messagesTruncated === false, "Acceptance acknowledgement requires a complete conversation window.");
  const messages = detail.messages;
  requireValue(Array.isArray(messages) && typeof expected?.taskId === "string" && expected.taskId.length > 0 &&
    typeof expected.id === "string" && expected.id.length > 0 && typeof expected.content === "string" &&
    expected.role === "user" && Number.isSafeInteger(expected.sequence) && expected.sequence > 0 &&
    messages.every((message) => message?.taskId === expected.taskId && Number.isSafeInteger(message.sequence) && message.sequence > 0),
  "Acceptance acknowledgement requires its own fixture conversation.");
  const pending = messages.filter((message) => message.role === "user" && message.sequence <= expected.sequence && message.acknowledgedAt === null);
  requireValue(pending.length === 1 && pending[0].id === expected.id && pending[0].sequence === expected.sequence &&
    pending[0].content === expected.content && expected.acknowledgedAt === null,
  "Acceptance refuses to acknowledge an unexpected or already acknowledged user message.");
  return expected.sequence;
}

/** Timing is a client-observed polling upper bound, never a delivered/read time. */
export async function observeExplicitAcknowledgement({ acknowledge, readReceipt, signal, timeoutMs = 25_000 }) {
  assertActive(signal);
  const started = performance.now(), ackRequestStartedAt = new Date().toISOString();
  await acknowledge();
  assertActive(signal);
  const responded = performance.now(), ackResponseReceivedAt = new Date().toISOString();
  const deadline = responded + timeoutMs;
  let pollAttempts = 0;
  do {
    assertActive(signal);
    const receipt = await readReceipt();
    assertActive(signal);
    pollAttempts += 1;
    if (receipt) {
      const observed = performance.now();
      return { receipt, timing: {
        kind: "client-monotonic-polling-upper-bound", ackRequestStartedAt, ackResponseReceivedAt,
        domReceiptObservedAt: new Date().toISOString(),
        ackRequestToObservedDomMs: Math.round((observed - started) * 1000) / 1000,
        ackResponseToObservedDomMs: Math.round((observed - responded) * 1000) / 1000,
        pollIntervalMs: POLL_INTERVAL_MS, pollAttempts,
      } };
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  } while (performance.now() < deadline);
  throw new Error("Acceptance timed out observing the explicit acknowledgement on its original message.");
}
