import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";

import { validateTaskCoordinationMessageCausality } from "../../packages/control-plane-contract/src/index.js";
import { TaskRegistry } from "../../packages/control-plane/src/task-registry.js";
import {
  context, database, fixture, input, openRegistry, task, type Fixture,
} from "./task-coordination-piggyback-fixture.js";

function transfer(f: Fixture, taskId: string, from: string, to: string, principal: string) {
  f.registry.unassignTask({ taskId, agentId: from }, principal);
  return f.registry.claimTask({ taskId, agentId: to, agentName: to + " name",
    expectedCurrentAgentId: null }, principal, "transport-" + to);
}

function mailbox(taskId: string, agentId: string) {
  return { taskId, agentId, sessionId: "mailbox-" + agentId };
}

function immutableMail(db: DatabaseSync, ids: readonly string[]) {
  return ids.map(id => db.prepare("SELECT * FROM task_coordination_v2_messages WHERE id = ?").get(id));
}

it("keeps exact Agent mail and its receipts out of a replacement owner's complete mailbox surface", async () => {
  const f = await fixture(), a = task(f, "a", "transport-a", "principal-a"),
    b = task(f, "b", "transport-b", "principal-b");
  const store = f.registry.coordinationStore(), db = database(f);
  const sender = context(f, "transport-a", "principal-a"), recipient = context(f, "transport-b", "principal-b");
  const readRequest = input(a, b, { expectedRecipientAgentId: "b", idempotencyKey: "exact-read" });
  const read = store.send(readRequest, sender);
  store.inbox(mailbox(b.id, "b"), recipient);
  const queuedRequest = input(a, b, { expectedRecipientAgentId: "b", deliveryMode: "piggyback", idempotencyKey: "exact-queued" });
  const queued = store.send(queuedRequest, sender);
  const legacy = store.send(input(a, b, { idempotencyKey: "task-addressed" }), sender);
  const exactIds = [read.message.id, queued.message.id];
  const before = immutableMail(db, exactIds);

  transfer(f, b.id, "b", "b-new", "principal-b");
  const replacement = context(f, "transport-b-new", "principal-b");
  const currentMailbox = mailbox(b.id, "b-new");
  expect(store.piggybackForSession(replacement)).toBeNull();
  expect(store.inbox(currentMailbox, replacement).messages.map(message => message.id)).toEqual([legacy.message.id]);
  expect(store.pending({ agentId: "b-new" }, replacement)).toMatchObject({
    totalPendingMessageCount: 1, entries: [{ messages: [{ id: legacy.message.id }] }],
  });
  expect(f.registry.requiredTask(b.id).coordinationPendingCount).toBe(1);
  expect(() => store.thread({ ...currentMailbox, correlationId: read.message.correlationId }, replacement))
    .toThrowError(expect.objectContaining({ code: "TASK_NOT_FOUND" }));
  expect(() => store.acknowledge({ ...currentMailbox, messageId: read.message.id }, replacement))
    .toThrowError(expect.objectContaining({ code: "TASK_NOT_FOUND" }));
  expect(() => store.reply({ sourceTaskId: b.id, sourceSessionId: "mailbox-b-new", sourceAgentId: "b-new",
    replyToMessageId: read.message.id, content: "This is addressed to the former Agent.", idempotencyKey: "wrong-reply" }, replacement))
    .toThrowError(expect.objectContaining({ code: "TASK_NOT_FOUND" }));
  expect(store.acknowledgeThrough({ ...currentMailbox, throughSequence: legacy.message.recipientSequence }, replacement))
    .toMatchObject({ changedCount: 1, pendingCount: 0 });
  expect(() => store.inbox(mailbox(b.id, "b"), recipient)).toThrowError(expect.objectContaining({ code: "POLICY_DENIED" }));
  expect(immutableMail(db, exactIds)).toEqual(before);
  expect(f.registry.requiredTask(b.id).coordinationPendingCount).toBe(0);

  const operator = store.operatorInboxForTask(b.id);
  expect(operator.messages).toHaveLength(3);
  expect(operator).toMatchObject({ pendingCount: 0, unreadCount: 0 });
  for (const message of operator.messages) validateTaskCoordinationMessageCausality(message, operator.generatedAt);
  const outbox = store.outbox(mailbox(a.id, "a"), sender);
  expect(outbox.pendingDeliveryOrAcknowledgementCount).toBe(0);
  for (const id of exactIds) {
    expect(outbox.messages.find(message => message.id === id)).toMatchObject({
      deliveryState: "recipient-changed", recipient: { addressMode: "agent", intendedAgentId: "b", ownershipCurrent: false },
    });
  }
  expect(outbox.messages.find(message => message.id === read.message.id)).toMatchObject({
    deliveredAt: expect.any(String), readAt: expect.any(String),
    recipient: { deliveredAgentId: "b" },
  });
  expect(store.send(queuedRequest, sender)).toMatchObject({
    created: false, message: { id: queued.message.id, deliveryState: "recipient-changed" },
  });
  const { expectedRecipientAgentId: _, ...taskAddressed } = queuedRequest;
  expect(() => store.send(taskAddressed, sender)).toThrow(/idempotency/iu);
  expect(() => store.send({ ...queuedRequest, expectedRecipientAgentId: "b-new" }, sender)).toThrow(/idempotency/iu);
  expect(() => store.send({ ...queuedRequest, idempotencyKey: "stale-new-send" }, sender))
    .toThrowError(expect.objectContaining({ status: 409 }));
  expect(immutableMail(db, exactIds)).toEqual(before);
  expect(db.prepare("SELECT COUNT(*) AS count FROM task_coordination_v2_messages").get()).toMatchObject({ count: 3 });

  f.registry.close();
  const reopened = openRegistry(f.databasePath);
  expect(reopened.coordinationStore().send(queuedRequest, sender)).toMatchObject({
    created: false, message: { id: queued.message.id, recipient: { addressMode: "agent" } },
  });
  expect(reopened.coordinationStore().inbox(currentMailbox, replacement).messages.map(message => message.id)).toEqual([legacy.message.id]);
  expect(immutableMail(db, exactIds)).toEqual(before);
});

it("returns exact replies only to the original sending Agent and replays the persisted receipt after a handoff", async () => {
  const f = await fixture(), a = task(f, "a"), b = task(f, "b"), c = task(f, "c"), d = task(f, "d");
  const store = f.registry.coordinationStore(), db = database(f);
  const rejectedParent = store.send(input(a, b, { expectedRecipientAgentId: "b" }), context(f, "transport-a"));
  transfer(f, a.id, "a", "a-new", "principal-shared");
  expect(() => store.reply({ sourceTaskId: b.id, sourceSessionId: "mailbox-b", sourceAgentId: "b",
    replyToMessageId: rejectedParent.message.id, content: "Must not go to a-new.", idempotencyKey: "rejected-reply" },
    context(f, "transport-b"))).toThrowError(expect.objectContaining({ status: 409 }));
  expect(db.prepare("SELECT acknowledged_at, replied_at FROM task_coordination_v2_messages WHERE id = ?")
    .get(rejectedParent.message.id)).toMatchObject({ acknowledged_at: null, replied_at: null });

  const parent = store.send(input(c, d, { expectedRecipientAgentId: "d", idempotencyKey: "exact-parent" }), context(f, "transport-c"));
  const replyInput = { sourceTaskId: d.id, sourceSessionId: "mailbox-d", sourceAgentId: "d",
    replyToMessageId: parent.message.id, content: "For the original sender.", idempotencyKey: "exact-reply" };
  const reply = store.reply(replyInput, context(f, "transport-d"));
  expect(reply).toMatchObject({ created: true, message: {
    replyToMessageId: parent.message.id, deliveryMode: "pull",
    recipient: { addressMode: "agent", intendedAgentId: "c" },
  } });
  const before = immutableMail(db, [parent.message.id, reply.message.id]);
  transfer(f, c.id, "c", "c-new", "principal-shared");
  expect(store.inbox(mailbox(c.id, "c-new"), context(f, "transport-c-new")).messages).toEqual([]);
  expect(store.reply(replyInput, context(f, "transport-d"))).toMatchObject({
    created: false, message: { id: reply.message.id, deliveryState: "recipient-changed" },
  });
  expect(() => store.reply({ ...replyInput, content: "Changed body." }, context(f, "transport-d"))).toThrow(/idempotency/iu);
  transfer(f, d.id, "d", "d-new", "principal-shared");
  const replacement = context(f, "transport-d-new");
  expect(store.outbox(mailbox(d.id, "d-new"), replacement)).toMatchObject({
    messages: [], pendingDeliveryOrAcknowledgementCount: 0,
  });
  expect(() => store.thread({ ...mailbox(d.id, "d-new"), correlationId: parent.message.correlationId }, replacement))
    .toThrowError(expect.objectContaining({ code: "TASK_NOT_FOUND" }));
  expect(() => store.cancel({ sourceTaskId: d.id, sourceSessionId: "mailbox-d-new", sourceAgentId: "d-new",
    messageId: reply.message.id }, replacement)).toThrowError(expect.objectContaining({ code: "TASK_NOT_FOUND" }));
  expect(immutableMail(db, [parent.message.id, reply.message.id])).toEqual(before);
  const operator = store.operatorInboxForTask(d.id);
  expect(operator.messages.find(message => message.id === parent.message.id)?.deliveryState).toBe("replied");
  for (const message of operator.messages) validateTaskCoordinationMessageCausality(message, operator.generatedAt);
});

it("compares the recipient after acquiring the writer lock and rolls back every attempted send side effect on a race", async () => {
  const f = await fixture(), a = task(f, "race-a"), b = task(f, "race-b");
  const claimant = new TaskRegistry({ databasePath: f.databasePath });
  const original = DatabaseSync.prototype.exec;
  let moved = false;
  const spy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function(this: DatabaseSync, sql: string) {
    if (!moved && sql.trim().replace(/;$/u, "").toUpperCase() === "BEGIN IMMEDIATE") {
      moved = true;
      claimant.unassignTask({ taskId: b.id, agentId: "race-b" }, "principal-shared");
      claimant.claimTask({ taskId: b.id, agentId: "race-new", agentName: "Race new",
        expectedCurrentAgentId: null }, "principal-shared", "transport-race-new");
    }
    return original.call(this, sql);
  });
  try {
    expect(() => f.registry.coordinationStore().send(input(a, b, { expectedRecipientAgentId: "race-b" }),
      context(f, "transport-race-a"))).toThrowError(expect.objectContaining({ status: 409 }));
  } finally { spy.mockRestore(); claimant.close(); }
  expect(moved).toBe(true);
  expect(f.registry.requiredTask(b.id).agent.id).toBe("race-new");
  const db = database(f);
  for (const table of ["messages", "cursors", "sessions"]) {
    expect(db.prepare("SELECT COUNT(*) AS count FROM task_coordination_v2_" + table).get()).toMatchObject({ count: 0 });
  }
  const legacy = f.registry.coordinationStore().send(input(a, b), context(f, "transport-race-a"));
  expect(legacy.message.recipient).toMatchObject({ addressMode: "task", intendedAgentId: "race-new" });
});

it("projects pending counts, ownership and messages from one database snapshot during a handoff", async () => {
  const f = await fixture(), a = task(f, "snapshot-a"), b = task(f, "snapshot-b");
  const store = f.registry.coordinationStore();
  const sent = store.send(input(a, b, { expectedRecipientAgentId: "snapshot-b" }), context(f, "transport-snapshot-a"));
  const claimant = new TaskRegistry({ databasePath: f.databasePath });
  const original = DatabaseSync.prototype.prepare;
  let moved = false;
  const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function(this: DatabaseSync, sql: string) {
    if (!moved && sql.includes("p.name AS project_name") && sql.includes("WHERE t.id = ?")) {
      moved = true;
      claimant.unassignTask({ taskId: b.id, agentId: "snapshot-b" }, "principal-shared");
      claimant.claimTask({ taskId: b.id, agentId: "snapshot-new", agentName: "Snapshot new",
        expectedCurrentAgentId: null }, "principal-shared", "transport-snapshot-new");
    }
    return original.call(this, sql);
  });
  try {
    expect(store.pending({ agentId: "snapshot-b" }, context(f, "transport-snapshot-b"))).toMatchObject({
      totalPendingMessageCount: 1, totalTaskCount: 1,
      entries: [{ pendingCount: 1, messages: [{
        id: sent.message.id, deliveryState: "queued",
        recipient: { intendedAgentId: "snapshot-b", ownershipCurrent: true },
      }] }],
    });
  } finally { spy.mockRestore(); claimant.close(); }
  expect(moved).toBe(true);
  expect(f.registry.requiredTask(b.id).agent.id).toBe("snapshot-new");
  for (const agentId of ["snapshot-b", "snapshot-new"]) {
    expect(store.pending({ agentId }, context(f, "transport-" + agentId))).toMatchObject({
      totalPendingMessageCount: 0, entries: [],
    });
  }
});
