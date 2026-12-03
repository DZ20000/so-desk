import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AcknowledgeTaskCoordinationMessageResult,
  BroadcastTaskCoordinationMessageResult,
  DesktopTaskHeartbeatResult,
  SendTaskCoordinationMessageResult,
  TaskCoordinationDeliveryMode,
  TaskCoordinationInbox,
  TaskCoordinationOutbox,
} from "../../packages/control-plane-contract/src/index.js";
import {
  conversation,
  coordinationIds,
  createCoordinationMcpFixture,
  primary,
  textBlocks,
  type CoordinationAgent,
  type CoordinationMcpFixture,
  type ToolReply,
} from "./fixtures/task-coordination-mcp.js";

let fixture: CoordinationMcpFixture;
beforeEach(async () => { fixture = await createCoordinationMcpFixture(); });
afterEach(async () => { await fixture?.close(); });

async function send(
  sender: CoordinationAgent, recipient: CoordinationAgent, key: string,
  options: { deliveryMode?: TaskCoordinationDeliveryMode; requiresAcknowledgement?: boolean; content?: string } = {},
) {
  return primary(await sender.call<SendTaskCoordinationMessageResult>("tasks.coordination.send", {
    ...sender.source, targetTaskId: recipient.task.id, idempotencyKey: key,
    content: "Coordination " + key, requiresAcknowledgement: true, ...options,
  }));
}

async function outbox(sender: CoordinationAgent) {
  const reply = await sender.call<TaskCoordinationOutbox>("tasks.coordination.outbox", sender.mailbox);
  expect(reply.structuredContent?.coordinationInbox).toBeUndefined();
  return primary(reply);
}

function expectUserAndCoordination(reply: ToolReply, taskId: string, messageId: string, content: string) {
  expect(reply.structuredContent?.operatorInbox).toMatchObject({
    totalPendingUserMessageCount: 1,
    entries: [expect.objectContaining({
      task: expect.objectContaining({ id: taskId }),
      pendingUserMessages: [expect.objectContaining({ role: "user", content })],
    })],
  });
  expect(coordinationIds(reply)).toEqual([messageId]);
  expect(reply.structuredContent?.coordinationInbox).toMatchObject({
    schemaVersion: "scr.task-coordination-piggyback/v1", advisory: true, taskId,
  });
  expect(reply.content?.filter(item => item.type === "text")).toHaveLength(1);
  expect(reply.content?.[0]?.type).toBe("text");
  const firstText = reply.content?.[0]?.text ?? "";
  expect(firstText.startsWith(JSON.stringify(reply.structuredContent?.result, null, 2) + "\n\nSOVEREIGN_TASK_INBOX")).toBe(true);
  expect(firstText).toContain("SOVEREIGN_TASK_COORDINATION");
  expect(firstText.indexOf("SOVEREIGN_TASK_COORDINATION")).toBeGreaterThan(firstText.indexOf("SOVEREIGN_TASK_INBOX"));
}

describe("Task coordination through the real HTTP gateway and registry", () => {
  it("keeps pull replay compatible and delivers only to the bound recipient until explicit acknowledgement", async () => {
    const sender = await fixture.agent("sender");
    const target = await fixture.agent("target");
    const unrelated = await fixture.agent("unrelated");
    const unbound = await fixture.transport();
    const legacy = await send(sender, target, "legacy");
    expect(legacy.message.deliveryMode).toBe("pull");
    const replay = await send(sender, target, "legacy", { deliveryMode: "pull" });
    expect(replay).toMatchObject({ created: false, message: { id: legacy.message.id } });
    expect(coordinationIds(await target.call("system.info"))).toEqual([]);

    const queued = await send(sender, target, "automatic", { deliveryMode: "piggyback" });
    const [received, own, other, noTask] = await Promise.all([
      target.call("system.info"), sender.call("system.info"), unrelated.call("system.info"),
      fixture.call(unbound, "system.info"),
    ]);
    primary(received);
    expect(coordinationIds(received)).toEqual([queued.message.id]);
    for (const reply of [own, other, noTask]) expect(reply.structuredContent?.coordinationInbox).toBeUndefined();
    const first = received.structuredContent!.coordinationInbox!;
    expect(first).toMatchObject({
      advisory: true, taskId: target.task.id, sessionId: target.transportId, pendingCount: 1,
      messages: [expect.objectContaining({
        sender: expect.objectContaining({ taskId: sender.task.id, agentId: sender.agentId }),
        recipient: expect.objectContaining({ taskId: target.task.id, deliveredSessionId: target.transportId }),
        deliveryState: "read", acknowledgedAt: null,
      })],
    });
    expect(textBlocks(received)).toMatch(/advisory/i);
    const repeated = await target.call("system.info");
    expect(repeated.structuredContent?.coordinationInbox?.messages).toEqual(first.messages);

    const manual = await target.call<TaskCoordinationInbox>("tasks.coordination.inbox", {
      ...target.mailbox, pendingOnly: true,
    });
    expect(primary(manual).messages.map(message => message.id)).toEqual([legacy.message.id, queued.message.id]);
    expect(manual.structuredContent?.coordinationInbox).toBeUndefined();
    expect(textBlocks(manual)).not.toContain("SOVEREIGN_TASK_COORDINATION");
    const acknowledged = await target.call<AcknowledgeTaskCoordinationMessageResult>(
      "tasks.coordination.acknowledge", { ...target.mailbox, messageId: queued.message.id },
    );
    expect(primary(acknowledged)).toMatchObject({ changed: true, message: { deliveryState: "acknowledged" } });
    expect(coordinationIds(acknowledged)).toEqual([]);
    expect(coordinationIds(await target.call("system.info"))).toEqual([]);
    expect((await outbox(sender)).messages.find(message => message.id === queued.message.id)?.acknowledgedAt)
      .toEqual(expect.any(String));
  });

  it("isolates metadata conversations on a shared transport and requires rebinding after its epoch closes", async () => {
    const sender = await fixture.agent("sender");
    const shared = await fixture.transport();
    const a = await fixture.agent("a", { transportId: shared, metadata: conversation("A") });
    const b = await fixture.agent("b", { transportId: shared, metadata: conversation("B") });
    const broadcast = primary(await sender.call<BroadcastTaskCoordinationMessageResult>(
      "tasks.coordination.broadcast", {
        ...sender.source, targetTaskIds: [a.task.id, b.task.id], content: "Shared advisory",
        idempotencyKey: "broadcast", deliveryMode: "piggyback", requiresAcknowledgement: true,
      },
    ));
    expect(broadcast.createdCount).toBe(2);
    const aId = broadcast.messages.find(message => message.recipient.taskId === a.task.id)!.id;
    const bId = broadcast.messages.find(message => message.recipient.taskId === b.task.id)!.id;
    expect(aId).not.toBe(bId);
    const [aReply, bReply, unbound, noMetadata] = await Promise.all([
      a.call("system.info"), b.call("system.info"),
      fixture.call(shared, "system.info", {}, conversation("C")),
      fixture.call(shared, "system.info"),
    ]);
    expect(coordinationIds(aReply)).toEqual([aId]);
    expect(coordinationIds(bReply)).toEqual([bId]);
    expect(coordinationIds(unbound)).toEqual([]);
    expect(coordinationIds(noMetadata)).toEqual([]);
    const aContext = aReply.structuredContent!.coordinationInbox!.sessionId;
    const bContext = bReply.structuredContent!.coordinationInbox!.sessionId;
    expect(aContext).toMatch(/^conversation-/);
    expect(aContext).not.toBe(bContext);
    const rotated = await fixture.transport();
    const associated = await fixture.call(rotated, "system.info", {}, conversation("A"));
    expect(associated.structuredContent?.coordinationInbox?.sessionId).toBe(aContext);
    expect(coordinationIds(associated)).toEqual([aId]);

    await fixture.deleteTransport(shared);
    const [closedA, closedB] = await Promise.all([
      fixture.call(rotated, "system.info", {}, conversation("A")),
      fixture.call(rotated, "system.info", {}, conversation("B")),
    ]);
    expect(coordinationIds(closedA)).toEqual([]);
    expect(coordinationIds(closedB)).toEqual([]);
    primary(await fixture.call(rotated, "tasks.heartbeat", {
      taskId: a.task.id, agentId: a.agentId,
    }, conversation("A")));
    const rebound = await fixture.call(rotated, "system.info", {}, conversation("A"));
    expect(coordinationIds(rebound)).toEqual([aId]);
    expect(rebound.structuredContent?.coordinationInbox?.sessionId).not.toBe(aContext);
    expect(rebound.structuredContent?.coordinationInbox?.messages[0]?.recipient.deliveredSessionId).toBe(aContext);
    expect(coordinationIds(await fixture.call(rotated, "system.info", {}, conversation("B")))).toEqual([]);
  });

  it("keeps user acknowledgement separate and supports reply, cancellation and one-time no-ack delivery", async () => {
    const sender = await fixture.agent("sender");
    const target = await fixture.agent("target");
    const unrelated = await fixture.agent("unrelated");
    const parent = await send(sender, target, "parent", { deliveryMode: "piggyback" });
    const userText = "Local operator instruction";
    const userMessage = fixture.registry.addUserMessage(target.task.id, userText).messages.at(-1)!;
    expect(userMessage.role).toBe("user");
    const normal = await target.call("system.info");
    primary(normal);
    expectUserAndCoordination(normal, target.task.id, parent.message.id, userText);
    const error = await target.call("files.read", { workspaceId: "coordination-http", path: "missing.txt" });
    expect(error.isError).toBe(true);
    expect(textBlocks(error)).toMatch(/PATH_NOT_FOUND|not exist/i);
    expectUserAndCoordination(error, target.task.id, parent.message.id, userText);

    const heartbeat = await target.call<DesktopTaskHeartbeatResult>("tasks.heartbeat", {
      taskId: target.task.id, agentId: target.agentId, acknowledgeThroughSequence: userMessage.sequence,
    });
    expect(primary(heartbeat).pendingUserMessages).toEqual([]);
    expect(heartbeat.structuredContent?.operatorInbox).toBeUndefined();
    expect(coordinationIds(heartbeat)).toEqual([parent.message.id]);
    expect((await outbox(sender)).messages[0]?.acknowledgedAt).toBeNull();

    const reply = primary(await target.call<SendTaskCoordinationMessageResult>("tasks.coordination.reply", {
      ...target.source, replyToMessageId: parent.message.id, content: "Confirmed by target",
      idempotencyKey: "reply", deliveryMode: "piggyback", requiresAcknowledgement: true,
    }));
    expect(reply.message).toMatchObject({
      deliveryMode: "piggyback", replyToMessageId: parent.message.id,
      sender: { taskId: target.task.id }, recipient: { taskId: sender.task.id },
    });
    expect((await outbox(sender)).messages[0]).toMatchObject({
      id: parent.message.id, acknowledgedAt: expect.any(String),
      repliedAt: expect.any(String), deliveryState: "replied",
    });
    const [toSender, toTarget, toOther] = await Promise.all([
      sender.call("system.info"), target.call("system.info"), unrelated.call("system.info"),
    ]);
    expect(coordinationIds(toSender)).toEqual([reply.message.id]);
    expect(coordinationIds(toTarget)).toEqual([]);
    expect(coordinationIds(toOther)).toEqual([]);
    primary(await sender.call("tasks.coordination.acknowledge", { ...sender.mailbox, messageId: reply.message.id }));

    const cancelled = await send(sender, target, "cancelled", { deliveryMode: "piggyback" });
    expect(coordinationIds(await target.call("system.info"))).toEqual([cancelled.message.id]);
    primary(await sender.call("tasks.coordination.cancel", { ...sender.source, messageId: cancelled.message.id }));
    expect(coordinationIds(await target.call("system.info"))).toEqual([]);
    const oneTime = await send(sender, target, "one-time", {
      deliveryMode: "piggyback", requiresAcknowledgement: false,
    });
    const delivered = await target.call("system.info");
    expect(coordinationIds(delivered)).toEqual([oneTime.message.id]);
    expect(delivered.structuredContent?.coordinationInbox?.pendingCount).toBe(0);
    expect(coordinationIds(await target.call("system.info"))).toEqual([]);
  });

  it("preserves primary success, primary error and operator mail when the real store query fails", async () => {
    const sender = await fixture.agent("sender");
    const target = await fixture.agent("target");
    const queued = await send(sender, target, "recoverable", { deliveryMode: "piggyback" });
    fixture.registry.addUserMessage(target.task.id, "Keep the user inbox available");
    const spy = vi.spyOn(fixture.registry.coordinationStore(), "piggybackForSession")
      .mockImplementation(() => { throw new Error("fixture query failure"); });
    try {
      const success = await target.call("system.info");
      primary(success);
      expect(success.structuredContent?.operatorInbox?.totalPendingUserMessageCount).toBe(1);
      expect(success.structuredContent?.coordinationInbox).toBeUndefined();
      const error = await target.call("files.read", { workspaceId: "coordination-http", path: "missing.txt" });
      expect(error.isError).toBe(true);
      expect(textBlocks(error)).toMatch(/PATH_NOT_FOUND|not exist/i);
      expect(error.structuredContent?.operatorInbox?.totalPendingUserMessageCount).toBe(1);
      expect(error.structuredContent?.coordinationInbox).toBeUndefined();
      expect(textBlocks(success) + textBlocks(error)).not.toContain("fixture query failure");
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
    expect((await outbox(sender)).messages[0]).toMatchObject({
      id: queued.message.id, deliveryState: "queued", deliveredAt: null, readAt: null,
    });
    expectUserAndCoordination(await target.call("system.info"), target.task.id, queued.message.id,
      "Keep the user inbox available");
  });

  it("rechecks the real lease at completion when it closes during an in-flight tool", async () => {
    const sender = await fixture.agent("sender");
    const target = await fixture.agent("target");
    const queued = await send(sender, target, "during-tool", { deliveryMode: "piggyback" });
    const held = target.call<{ held: boolean }>("fixture.hold");
    const capturedSession = await Promise.race([
      fixture.holdEntered, held.then(() => { throw new Error("Hold completed before fixture release"); }),
    ]);
    expect(capturedSession).toBe(target.transportId);
    expect(fixture.registry.closeSession("chatgpt-web", capturedSession, "fixture-close")).toContain(target.task.id);
    fixture.releaseHold();
    const completed = await held;
    expect(primary(completed)).toEqual({ held: true });
    expect(completed.structuredContent?.coordinationInbox).toBeUndefined();
    expect((await outbox(sender)).messages[0]).toMatchObject({
      id: queued.message.id, deliveredAt: null, readAt: null, deliveryState: "queued",
    });
    expect(coordinationIds(await target.call("system.info"))).toEqual([]);
  });

  it("never loses no-ack messages to JSON escaping or UTF-8 budgets after marking them read", async () => {
    const sender = await fixture.agent("sender");
    const target = await fixture.agent("target");
    const contents = [
      '"\\'.repeat(4_000), "中文日韓".repeat(2_000),
      '"\\'.repeat(4_000), "漢字協作".repeat(2_000),
    ];
    const sent = [];
    for (let index = 0; index < contents.length; index++) {
      sent.push((await send(sender, target, "large-" + index, {
        deliveryMode: "piggyback", requiresAcknowledgement: false, content: contents[index]!,
      })).message);
    }
    const received = new Set<string>();
    let finalPending: number | undefined;
    for (let page = 0; page < contents.length && received.size < sent.length; page++) {
      const reply = await target.call("system.info");
      primary(reply);
      const inbox = reply.structuredContent?.coordinationInbox;
      expect(inbox).toBeDefined();
      expect(inbox!.messages.length).toBeGreaterThan(0);
      expect(Buffer.byteLength(JSON.stringify(inbox), "utf8")).toBeLessThanOrEqual(32_768);
      for (const message of inbox!.messages) {
        expect(received.has(message.id)).toBe(false);
        expect(message.content).toBe(sent.find(original => original.id === message.id)?.content);
        received.add(message.id);
      }
      finalPending = inbox!.pendingCount;
      const persisted = await outbox(sender);
      expect(persisted.messages.filter(message => message.readAt !== null).map(message => message.id).sort())
        .toEqual([...received].sort());
      expect(persisted.messages.filter(message => !received.has(message.id))
        .every(message => message.deliveredAt === null && message.readAt === null)).toBe(true);
    }
    expect([...received].sort()).toEqual(sent.map(message => message.id).sort());
    expect(finalPending).toBe(0);
    expect(coordinationIds(await target.call("system.info"))).toEqual([]);
  });
});
