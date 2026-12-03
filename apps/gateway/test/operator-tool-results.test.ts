import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createPrincipal, PolicyEngine } from "@sovereign/runtime-core";
import { defineTool, ToolCatalog } from "@sovereign/toolkit";
import { createMcpToolCompletion } from "../src/mcp-tool-completion.js";
import { fixture, hostMeta, imageBase64, secondToken, type CoordinationFixture } from "./coordination-gateway-fixture.js";

let current: CoordinationFixture;
beforeEach(async () => { current = await fixture(); current.provider = () => null; });
afterEach(async () => { await current.close(); });
const structured = (reply: CallToolResult) => reply.structuredContent as Record<string, unknown>;
const primary = (reply: CallToolResult) => structured(reply).result as Record<string, unknown>;
const notice = (taskId: string) => ({
  totalPendingUserMessageCount: 1,
  entries: [{ task: { id: taskId }, pendingUserMessages: [{ content: "Message for " + taskId }] }],
});
const firstText = (reply: CallToolResult) => {
  const first = reply.content[0];
  expect(first?.type).toBe("text");
  return first?.type === "text" ? first.text : "";
};

describe("session-scoped operator notices over MCP", () => {
  it("never falls back to the account inbox when there is no scoped provider result", async () => {
    current.operatorPending = true;
    current.operatorProvider = undefined;
    const { sessionId } = await current.initialize();
    const reply = await current.call(sessionId, "fixture.echo");
    expect(JSON.parse(firstText(reply)).value).toBe(42);
    expect(structured(reply)).not.toHaveProperty("operatorInbox");
    expect(JSON.stringify(reply)).not.toContain("human-task");
    const explicit = await current.call(sessionId, "tasks.inbox");
    expect(primary(explicit).totalPendingUserMessageCount).toBe(1);
    expect(primary(explicit).tasks).toHaveLength(1);
    expect(structured(explicit)).not.toHaveProperty("operatorInbox");
  });

  it("delivers the result and current Task notice to clients that read only the first text", async () => {
    current.operatorProvider = () => notice("task-A");
    const { sessionId } = await current.initialize();
    const reply = await current.call(sessionId, "fixture.echo");
    const text = firstText(reply);
    expect(reply.content.filter(item => item.type === "text")).toHaveLength(1);
    expect(text.startsWith(JSON.stringify(primary(reply), null, 2))).toBe(true);
    expect(text).toContain('"value": 42');
    expect(text).toContain("SOVEREIGN_TASK_INBOX");
    expect(text.indexOf('"value": 42')).toBeLessThan(text.indexOf("SOVEREIGN_TASK_INBOX"));
    expect(structured(reply).operatorInbox).toEqual(notice("task-A"));
    expect(current.operatorRequests).toEqual([{ principalId: "owner", sessionId, messageLimit: 20 }]);
  });

  it("keeps simultaneous host conversations and different principals separate", async () => {
    current.operatorProvider = () => null;
    const { sessionId } = await current.initialize();
    const other = await current.initialize(secondToken);
    const [a, b] = await Promise.all([
      current.call(sessionId, "fixture.echo", hostMeta("A")),
      current.call(sessionId, "fixture.echo", hostMeta("B")),
    ]);
    const aSession = primary(a).sessionId, bSession = primary(b).sessionId;
    expect(aSession).not.toBe(bSession);
    current.operatorProvider = request => request.principalId !== "owner" ? null
      : request.sessionId === aSession ? notice("task-A")
      : request.sessionId === bSession ? notice("task-B") : null;
    const [toA, toB, unbound, foreign] = await Promise.all([
      current.call(sessionId, "fixture.echo", hostMeta("A")),
      current.call(sessionId, "fixture.echo", hostMeta("B")),
      current.call(sessionId, "fixture.echo", hostMeta("unbound")),
      current.call(other.sessionId, "fixture.echo", hostMeta("A"), secondToken),
    ]);
    expect(structured(toA).operatorInbox).toEqual(notice("task-A"));
    expect(structured(toB).operatorInbox).toEqual(notice("task-B"));
    expect(JSON.stringify(toA)).not.toContain("task-B");
    expect(JSON.stringify(toB)).not.toContain("task-A");
    expect(structured(unbound)).not.toHaveProperty("operatorInbox");
    expect(structured(foreign)).not.toHaveProperty("operatorInbox");
  });

  it.each(["fixture.fail", "files.read_image"])("preserves %s and its notice in the first text", async toolName => {
    current.operatorProvider = () => notice("task-A");
    const { sessionId } = await current.initialize();
    const reply = await current.call(sessionId, toolName);
    expect(firstText(reply)).toContain("SOVEREIGN_TASK_INBOX");
    expect(firstText(reply).startsWith(JSON.stringify(primary(reply), null, 2))).toBe(true);
    expect(reply.isError === true).toBe(toolName === "fixture.fail");
    if (toolName === "files.read_image") {
      expect(reply.content).toHaveLength(2);
      expect(reply.content[1]).toEqual({ type: "image", mimeType: "image/png", data: imageBase64 });
      expect(firstText(reply)).not.toContain(imageBase64);
    } else {
      expect(primary(reply)).toMatchObject({ error: { code: "INVALID_INPUT" } });
    }
  });

  it("rechecks delivery only after a long tool completes", async () => {
    let live = true;
    current.operatorProvider = () => live ? notice("task-A") : null;
    const { sessionId } = await current.initialize();
    const block = current.blockNextTool();
    const pending = current.call(sessionId, "fixture.wait");
    await block.started;
    expect(current.operatorRequests).toHaveLength(0);
    live = false;
    block.release();
    const reply = await pending;
    expect(primary(reply).value).toBe(42);
    expect(structured(reply)).not.toHaveProperty("operatorInbox");
    expect(current.operatorRequests).toHaveLength(1);
  });

  it.each(["fixture.echo", "fixture.fail"])("preserves %s if the scoped inbox fails", async toolName => {
    current.operatorProvider = () => { throw new Error("Inbox lookup failed."); };
    const { sessionId } = await current.initialize();
    const reply = await current.call(sessionId, toolName);
    expect(reply.isError === true).toBe(toolName === "fixture.fail");
    expect(structured(reply)).not.toHaveProperty("operatorInbox");
    expect(JSON.stringify(reply)).not.toContain("Inbox lookup failed.");
  });

  it("requires the task read capability before querying a scoped inbox", async () => {
    const provider = vi.fn(() => notice("task-A"));
    const catalog = new ToolCatalog([defineTool({
      name: "tasks.inbox", version: "1.0.0", title: "Inbox", description: "Capability fixture.",
      category: "tasks", requiredCapabilities: ["tasks.read"], sideEffect: "read", destructive: false,
      permissionLevel: "observe", approvalMode: "none",
    }, {}, () => notice("other-task"))], new PolicyEngine(), "fixture");
    const complete = createMcpToolCompletion(catalog, createPrincipal("owner", ["system.read"], []), undefined, provider);
    const reply = await complete("system.info", "bound-session", { platform: "win32" });
    expect(provider).not.toHaveBeenCalled();
    expect(structured(reply)).toEqual({ schemaVersion: "scr.mcp-tool-result/v2", result: { platform: "win32" } });
  });
});
