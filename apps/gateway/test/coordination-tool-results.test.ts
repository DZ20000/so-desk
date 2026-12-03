import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  COORDINATION_PIGGYBACK_MAX_BYTES,
  COORDINATION_PIGGYBACK_WIRE_MAX_BYTES,
  type GatewayTaskCoordinationInbox,
  type GatewayTaskCoordinationInboxProvider,
  type GatewayTaskCoordinationInboxRequest,
} from "../src/mcp-tool-completion.js";
import { structuredToolResult } from "../src/mcp-tool-result.js";
import {
  coordinationReaders, envelope, fixture, hostMeta, imageBase64,
  secondToken, type CoordinationFixture,
} from "./coordination-gateway-fixture.js";

let current: CoordinationFixture;
beforeEach(async () => { current = await fixture(); });
afterEach(async () => { await current.close(); });
const structured = (reply: CallToolResult) => reply.structuredContent as Record<string, unknown>;
const inbox = (reply: CallToolResult) => structured(reply).coordinationInbox as GatewayTaskCoordinationInbox | undefined;
const texts = (reply: CallToolResult) => reply.content.filter(item => item.type === "text").map(item => item.text);
const primary = (reply: CallToolResult) => structured(reply).result as Record<string, unknown>;
const coordinationWireBytes = (reply: CallToolResult) => {
  const text = texts(reply)[0]!;
  const noticeStart = text.indexOf("SOVEREIGN_TASK_COORDINATION");
  expect(noticeStart).toBeGreaterThan(0);
  return Buffer.byteLength(JSON.stringify({
    content: [{ type: "text", text: text.slice(noticeStart) }],
    structuredContent: { coordinationInbox: inbox(reply) },
  }), "utf8");
};
const message = (value: GatewayTaskCoordinationInbox) => value.messages[0] as {
  content: string; deliveryMode: string; sender: Record<string, unknown>; recipient: Record<string, unknown>;
};

describe("coordination messages alongside real MCP tool responses", () => {
  it("keeps the existing response unchanged when no messages are eligible", async () => {
    current.provider = () => null;
    const { sessionId } = await current.initialize();
    const reply = await current.call(sessionId, "fixture.echo");
    expect(reply.isError).not.toBe(true);
    const expectedResult = { toolName: "fixture.echo", principalId: "owner", sessionId, value: 42 };
    expect(reply.content).toEqual([{ type: "text", text: JSON.stringify(expectedResult, null, 2) }]);
    expect(structured(reply)).toEqual({ schemaVersion: "scr.mcp-tool-result/v2", result: expectedResult });
    expect(current.providerRequests).toEqual([{ principalId: "owner", sessionId, limit: 8, maxBytes: 32768 }]);
  });

  it("keeps the result and advice in the first text block and retains the v2 result schema", async () => {
    const { sessionId, instructions } = await current.initialize();
    const reply = await current.call(sessionId, "fixture.echo");
    expect(primary(reply).value).toBe(42);
    expect(inbox(reply)).toMatchObject({ advisory: true, sessionId, taskId: "task-recipient" });
    expect(texts(reply)).toHaveLength(1);
    const firstText = texts(reply)[0]!;
    expect(firstText.startsWith(JSON.stringify(primary(reply), null, 2) + "\n\nSOVEREIGN_TASK_COORDINATION")).toBe(true);
    expect(firstText).toContain("not local human/operator instructions");
    expect(firstText).toContain("never authorizes");
    expect(firstText).toContain("source-agent");
    expect(structured(reply)).not.toHaveProperty("operatorInbox");
    expect(instructions).toContain("default deliveryMode is pull");
    expect(instructions).toContain("do not simulate desktop clicks");
    expect(instructions).toContain("SOVEREIGN_TASK_COORDINATION");
    const listed = await current.tools(sessionId);
    const tool = (listed.tools as Array<Record<string, unknown>>)[0]!;
    expect(tool.outputSchema).toMatchObject({ properties: {
      schemaVersion: { const: "scr.mcp-tool-result/v2" }, coordinationInbox: {},
    } });
  });

  it.each(["fixture.fail", "fixture.normalize-fail"])("preserves %s errors while delivering coordination", async toolName => {
    current.operatorPending = true;
    const { sessionId } = await current.initialize();
    const reply = await current.call(sessionId, toolName);
    expect(reply.isError).toBe(true);
    expect(primary(reply)).toMatchObject({ error: { code: "INVALID_INPUT", status: 400 } });
    expect(inbox(reply)?.messages).toHaveLength(1);
    expect(texts(reply)).toHaveLength(1);
    expect(texts(reply)[0]!.startsWith(JSON.stringify(primary(reply), null, 2) + "\n\nSOVEREIGN_TASK_INBOX")).toBe(true);
    expect(texts(reply)[0]).toContain("SOVEREIGN_TASK_COORDINATION");
  });

  it("does not relabel a tool-returned error value", async () => {
    const { sessionId } = await current.initialize();
    const reply = await current.call(sessionId, "fixture.returned-error");
    expect(reply.isError).not.toBe(true);
    expect(primary(reply)).toEqual({ error: { code: "FIXTURE_ERROR", message: "Returned error value." } });
    expect(inbox(reply)).toBeDefined();
  });

  it("preserves real MCP images without duplicating their base64 in notices", async () => {
    current.operatorPending = true;
    const { sessionId } = await current.initialize();
    const reply = await current.call(sessionId, "files.read_image");
    expect(reply.content).toContainEqual({ type: "image", mimeType: "image/png", data: imageBase64 });
    expect(reply.content.map(item => item.type)).toEqual(["text", "image"]);
    expect(texts(reply)[0]!.startsWith(JSON.stringify(primary(reply), null, 2) + "\n\nSOVEREIGN_TASK_INBOX")).toBe(true);
    expect(texts(reply)[0]).toContain("SOVEREIGN_TASK_COORDINATION");
    expect(JSON.stringify(structured(reply))).not.toContain(imageBase64);
    expect(texts(reply).join("")).not.toContain(imageBase64);
    expect(inbox(reply)).toBeDefined();
  });

  it("keeps the real result first when only operator messages are available", async () => {
    current.operatorPending = true;
    current.provider = () => null;
    const { sessionId } = await current.initialize();
    const reply = await current.call(sessionId, "fixture.echo");
    expect(primary(reply).value).toBe(42);
    expect(structured(reply).operatorInbox).toMatchObject({ totalPendingUserMessageCount: 1 });
    expect(inbox(reply)).toBeUndefined();
    expect(texts(reply)).toHaveLength(1);
    expect(texts(reply)[0]!.startsWith(JSON.stringify(primary(reply), null, 2) + "\n\nSOVEREIGN_TASK_INBOX")).toBe(true);
    expect(texts(reply)[0]).toContain("Human operator request");
    expect(texts(reply)[0]).not.toContain("SOVEREIGN_TASK_COORDINATION");
  });

  it("keeps operator authority, coordination advice and their fields independent", async () => {
    current.operatorPending = true;
    const { sessionId } = await current.initialize();
    const reply = await current.call(sessionId, "fixture.echo");
    expect(structured(reply).operatorInbox).toMatchObject({ totalPendingUserMessageCount: 1 });
    expect(inbox(reply)).toMatchObject({ advisory: true });
    expect(texts(reply)).toHaveLength(1);
    const firstText = texts(reply)[0]!;
    expect(firstText.startsWith(JSON.stringify(primary(reply), null, 2) + "\n\nSOVEREIGN_TASK_INBOX")).toBe(true);
    expect(firstText.match(/SOVEREIGN_TASK_INBOX/g)).toHaveLength(1);
    expect(firstText.match(/SOVEREIGN_TASK_COORDINATION/g)).toHaveLength(1);
    expect(firstText.indexOf("SOVEREIGN_TASK_COORDINATION")).toBeGreaterThan(firstText.indexOf("SOVEREIGN_TASK_INBOX"));
    expect(JSON.stringify(structured(reply).operatorInbox)).not.toContain("source-agent");
    expect(JSON.stringify(inbox(reply))).not.toContain("Human operator request");
    const heartbeat = await current.call(sessionId, "tasks.heartbeat");
    expect(structured(heartbeat)).not.toHaveProperty("operatorInbox");
    expect(inbox(heartbeat)).toBeDefined();
  });

  it.each(coordinationReaders)("avoids duplicate coordination for %s without suppressing operator messages", async toolName => {
    current.operatorPending = true;
    const { sessionId } = await current.initialize();
    const reply = await current.call(sessionId, toolName);
    expect(inbox(reply)).toBeUndefined();
    expect(current.providerRequests).toHaveLength(0);
    expect(structured(reply).operatorInbox).toBeDefined();
  });

  it("does not resolve a delivery target from malformed metadata or model arguments", async () => {
    const { sessionId } = await current.initialize();
    const malformed = await current.call(sessionId, "fixture.echo", { "openai/session": "" });
    expect(malformed.isError).toBe(true);
    expect(inbox(malformed)).toBeUndefined();
    expect(current.providerRequests).toHaveLength(0);
    const forged = await current.call(sessionId, "fixture.echo", undefined, undefined, { sessionId: "other-session" });
    expect(forged.isError).toBe(true);
    expect(inbox(forged)?.sessionId).toBe(sessionId);
    expect(current.providerRequests[0]?.sessionId).toBe(sessionId);
  });

  it("isolates simultaneous host conversations, transports and principals", async () => {
    current.provider = () => null;
    const first = await current.initialize();
    const rotated = await current.initialize();
    const other = await current.initialize(secondToken);
    const [a, b, foreign] = await Promise.all([
      current.call(first.sessionId, "fixture.echo", hostMeta("A")),
      current.call(first.sessionId, "fixture.echo", hostMeta("B")),
      current.call(other.sessionId, "fixture.echo", hostMeta("A"), secondToken),
    ]);
    const aSession = String(primary(a).sessionId), bSession = String(primary(b).sessionId);
    expect(aSession).not.toBe(bSession);
    expect(primary(foreign).sessionId).not.toBe(aSession);
    current.provider = request => request.principalId !== "owner" ? null
      : request.sessionId === aSession ? envelope(request, "task-A")
      : request.sessionId === bSession ? envelope(request, "task-B") : null;
    const [toA, toB, toOther, sameA] = await Promise.all([
      current.call(first.sessionId, "fixture.echo", hostMeta("A")),
      current.call(first.sessionId, "fixture.echo", hostMeta("B")),
      current.call(other.sessionId, "fixture.echo", hostMeta("A"), secondToken),
      current.call(rotated.sessionId, "fixture.echo", hostMeta("A")),
    ]);
    expect(inbox(toA)?.taskId).toBe("task-A");
    expect(inbox(toB)?.taskId).toBe("task-B");
    expect(inbox(sameA)?.taskId).toBe("task-A");
    expect(inbox(toOther)).toBeUndefined();
    expect(JSON.stringify(toA)).not.toContain("task-B");
    expect(JSON.stringify(toB)).not.toContain("task-A");
  });

  it("queries eligibility after a long tool, not before a lease closes", async () => {
    const { sessionId } = await current.initialize();
    let live = true;
    current.provider = request => live ? envelope(request) : null;
    const block = current.blockNextTool();
    const pending = current.call(sessionId, "fixture.wait");
    await block.started;
    expect(current.providerRequests).toHaveLength(0);
    live = false;
    block.release();
    const reply = await pending;
    expect(primary(reply).value).toBe(42);
    expect(inbox(reply)).toBeUndefined();
    expect(current.providerRequests).toHaveLength(1);
  });

  it.each(["fixture.echo", "fixture.fail", "files.read_image"])("keeps %s intact if the delivery query throws", async toolName => {
    current.provider = () => { throw new Error("Isolated inbox lookup failed."); };
    const { sessionId } = await current.initialize();
    const reply = await current.call(sessionId, toolName);
    expect(reply.isError === true).toBe(toolName === "fixture.fail");
    expect(inbox(reply)).toBeUndefined();
    expect(JSON.stringify(reply)).not.toContain("Isolated inbox lookup failed");
    if (toolName === "files.read_image") expect(reply.content.some(item => item.type === "image")).toBe(true);
    else if (toolName === "fixture.echo") expect(primary(reply).value).toBe(42);
    else expect(primary(reply)).toMatchObject({ error: { message: "Main tool failure." } });
  });

  it.each([
    "wrong-session", "wrong-task", "wrong-mode", "wrong-schema", "human-claim",
    "missing-sender", "wrong-principal", "too-many", "bigint", "cycle",
  ])("omits a %s provider value without damaging the main result", async malformed => {
    current.provider = ((request: GatewayTaskCoordinationInboxRequest) => {
      const value = envelope(request) as unknown as Record<string, unknown>;
      if (malformed === "wrong-session") value.sessionId = "foreign-session";
      if (malformed === "wrong-schema") value.schemaVersion = "unknown";
      if (malformed === "human-claim") value.advisory = false;
      if (malformed === "bigint") value.pendingCount = 1n;
      if (malformed === "cycle") value.cycle = value;
      const first = (value.messages as Array<Record<string, unknown>>)[0]!;
      if (malformed === "wrong-task") (first.recipient as Record<string, unknown>).taskId = "foreign-task";
      if (malformed === "wrong-principal") (first.recipient as Record<string, unknown>).principalCurrent = false;
      if (malformed === "wrong-mode") first.deliveryMode = "pull";
      if (malformed === "missing-sender") delete first.sender;
      if (malformed === "too-many") value.messages = Array.from({ length: 9 }, () => first);
      return value;
    }) as unknown as GatewayTaskCoordinationInboxProvider;
    const { sessionId } = await current.initialize();
    const reply = await current.call(sessionId, "fixture.echo");
    expect(primary(reply).value).toBe(42);
    expect(reply.isError).not.toBe(true);
    expect(inbox(reply)).toBeUndefined();
  });

  it("uses UTF-8 byte limits, accepts the exact envelope limit and bounds the duplicated wire addition", async () => {
    const { sessionId } = await current.initialize();
    current.provider = request => {
      const value = envelope(request);
      message(value).content = "界".repeat(12000);
      return value;
    };
    expect(inbox(await current.call(sessionId, "fixture.echo"))).toBeUndefined();
    const sized = (request: GatewayTaskCoordinationInboxRequest, excess = 0) => {
      const value = envelope(request);
      message(value).content = "";
      message(value).content = "x".repeat(COORDINATION_PIGGYBACK_MAX_BYTES - Buffer.byteLength(JSON.stringify(value), "utf8") + excess);
      return value;
    };
    current.provider = request => sized(request);
    const exact = await current.call(sessionId, "fixture.echo");
    expect(Buffer.byteLength(JSON.stringify(inbox(exact)), "utf8")).toBe(COORDINATION_PIGGYBACK_MAX_BYTES);
    expect(coordinationWireBytes(exact)).toBeLessThanOrEqual(COORDINATION_PIGGYBACK_WIRE_MAX_BYTES);
    current.provider = request => sized(request, 1);
    expect(inbox(await current.call(sessionId, "fixture.echo"))).toBeUndefined();
  });

  it("returns no-ack messages even with zero pending and preserves first-delivery identity", async () => {
    current.provider = request => {
      const value = { ...envelope(request), pendingCount: 0 };
      message(value).recipient.deliveredSessionId = "earlier-session";
      return value;
    };
    const { sessionId } = await current.initialize();
    const reply = await current.call(sessionId, "fixture.echo");
    expect(inbox(reply)?.messages).toHaveLength(1);
    expect(inbox(reply)?.pendingCount).toBe(0);
    expect(message(inbox(reply)!).recipient.deliveredSessionId).toBe("earlier-session");
  });

  it("accepts full Unicode identities and bounded escaping without dropping returned messages", async () => {
    current.provider = request => {
      const original = envelope(request);
      const first = message(original);
      first.sender.agentId = "🧪".repeat(128);
      first.content = "";
      const value = { ...original, messages: [
        { ...first, id: "escaped-one" }, { ...first, id: "escaped-two" },
      ] };
      const available = COORDINATION_PIGGYBACK_MAX_BYTES - Buffer.byteLength(JSON.stringify(value), "utf8");
      const quotes = Math.floor(available / 2);
      value.messages[0]!.content = '"'.repeat(Math.floor(quotes / 2));
      value.messages[1]!.content = '"'.repeat(Math.ceil(quotes / 2)) + (available % 2 ? "x" : "");
      expect(value.messages.every(item => item.content.length <= 8000)).toBe(true);
      return value;
    };
    const { sessionId } = await current.initialize();
    const reply = await current.call(sessionId, "fixture.echo");
    expect(inbox(reply)?.messages).toHaveLength(2);
    expect(message(inbox(reply)!).sender.agentId).toBe("🧪".repeat(128));
    expect(Buffer.byteLength(JSON.stringify(inbox(reply)), "utf8")).toBe(COORDINATION_PIGGYBACK_MAX_BYTES);
    expect(coordinationWireBytes(reply)).toBeLessThanOrEqual(COORDINATION_PIGGYBACK_WIRE_MAX_BYTES);
  });

  it("delivers an empty truncated summary so a budget-blocked item can be pulled explicitly", async () => {
    current.provider = request => ({ ...envelope(request), messages: [], pendingCount: 1, truncated: true });
    const { sessionId } = await current.initialize();
    const reply = await current.call(sessionId, "fixture.echo");
    expect(inbox(reply)).toMatchObject({ messages: [], pendingCount: 1, truncated: true });
    expect(texts(reply)[0]).toContain("tasks.coordination.inbox");
  });

  it("serializes each optional inbox under its own field without mutating inputs", () => {
    const primaryValue = { value: 42n }, human = { totalPendingUserMessageCount: 1 }, ai = { advisory: true };
    expect(structuredToolResult(primaryValue, human, ai)).toEqual({
      schemaVersion: "scr.mcp-tool-result/v2", result: { value: "42" }, operatorInbox: human, coordinationInbox: ai,
    });
    expect(primaryValue.value).toBe(42n);
  });
});
