import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { context, database, fixture, input, openRegistry, task } from "./task-coordination-piggyback-fixture.js";

describe("coordination delivery preference and existing idempotency", () => {
  it("normalizes omitted and explicit pull to the original request identity", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b");
    const store = f.registry.coordinationStore();
    const request = input(a, b);
    const first = store.send(request, context(f, "transport-a"));
    const replay = store.send({ ...request, deliveryMode: "pull" }, context(f, "transport-a"));
    expect(first.message.deliveryMode).toBe("pull");
    expect(replay.created).toBe(false);
    expect(replay.message.id).toBe(first.message.id);
    const oldHash = createHash("sha256").update(JSON.stringify({ senderTaskId: a.id, recipientTaskId: b.id,
      kind: "message", content: request.content, requiresAcknowledgement: true, expiresAt: null, replyToMessageId: null })).digest("hex");
    expect(database(f).prepare("SELECT request_hash FROM task_coordination_v2_messages WHERE id = ?").get(first.message.id)).toMatchObject({ request_hash: oldHash });
    expect(() => store.send({ ...request, deliveryMode: "piggyback" }, context(f, "transport-a"))).toThrow(/idempotency/iu);
    expect(store.piggybackForSession(context(f, "transport-b"))).toBeNull();
    const pulled = store.inbox({ taskId: b.id, agentId: "b", sessionId: "mailbox-b" }, context(f, "transport-b"));
    expect(pulled.messages.map((message) => message.id)).toEqual([first.message.id]);
  });

  it("keeps piggyback mode immutable across exact send and broadcast retries", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b"); const c = task(f, "c");
    const store = f.registry.coordinationStore();
    const request = input(a, b, { deliveryMode: "piggyback" });
    const sent = store.send(request, context(f, "transport-a"));
    expect(store.send(request, context(f, "transport-a")).message.id).toBe(sent.message.id);
    expect(() => store.send({ ...request, deliveryMode: "pull" }, context(f, "transport-a"))).toThrow(/idempotency/iu);
    const { targetTaskId: _, ...source } = input(a, b, { idempotencyKey: "broadcast", deliveryMode: "piggyback" });
    const broadcast = store.broadcast({ ...source, targetTaskIds: [b.id, c.id] }, context(f, "transport-a"));
    expect(broadcast.messages.every((message) => message.deliveryMode === "piggyback")).toBe(true);
    expect(store.broadcast({ ...source, targetTaskIds: [c.id, b.id] }, context(f, "transport-a"))).toMatchObject({ createdCount: 0, replayedCount: 2, correlationId: broadcast.correlationId });
    expect(() => store.broadcast({ ...source, targetTaskIds: [b.id, c.id], deliveryMode: "pull" }, context(f, "transport-a"))).toThrow(/idempotency/iu);
    const count = database(f).prepare("SELECT COUNT(*) AS value FROM task_coordination_v2_messages").get();
    expect(() => store.broadcast({ ...source, idempotencyKey: "atomic-bad", targetTaskIds: [b.id, "missing-task"] }, context(f, "transport-a"))).toThrow();
    expect(database(f).prepare("SELECT COUNT(*) AS value FROM task_coordination_v2_messages").get()).toEqual(count);
  });

  it("does not inherit the parent delivery mode when replying and still acknowledges atomically", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b");
    const store = f.registry.coordinationStore();
    const first = store.send(input(a, b, { deliveryMode: "piggyback" }), context(f, "transport-a"));
    expect(store.piggybackForSession(context(f, "transport-b"))?.messages).toHaveLength(1);
    const replyInput = { sourceTaskId: b.id, sourceSessionId: "mailbox-b", sourceAgentId: "b", replyToMessageId: first.message.id, content: "Reply stays advisory.", idempotencyKey: "reply-1" };
    const reply = store.reply(replyInput, context(f, "transport-b"));
    expect(reply.message.deliveryMode).toBe("pull");
    expect(store.reply({ ...replyInput, deliveryMode: "pull" }, context(f, "transport-b")).message.id).toBe(reply.message.id);
    expect(() => store.reply({ ...replyInput, deliveryMode: "piggyback" }, context(f, "transport-b"))).toThrow(/idempotency/iu);
    expect(store.piggybackForSession(context(f, "transport-b"))).toBeNull();
    expect(store.piggybackForSession(context(f, "transport-a"))).toBeNull();
    expect(database(f).prepare("SELECT acknowledged_at, replied_at FROM task_coordination_v2_messages WHERE id = ?").get(first.message.id)).toMatchObject({ acknowledged_at: expect.any(String), replied_at: expect.any(String) });
    const second = store.send(input(a, b, { deliveryMode: "piggyback", idempotencyKey: "second" }), context(f, "transport-a"));
    store.reply({ ...replyInput, replyToMessageId: second.message.id, idempotencyKey: "reply-2", deliveryMode: "piggyback" }, context(f, "transport-b"));
    expect(store.piggybackForSession(context(f, "transport-a"))?.messages).toEqual([expect.objectContaining({ deliveryMode: "piggyback", replyToMessageId: second.message.id })]);
  });

  it("rejects unsupported preferences without a message or mailbox side effect", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b");
    const store = f.registry.coordinationStore();
    for (const mode of [null, "push", "", 1]) expect(() => store.send(input(a, b, { deliveryMode: mode as never }), context(f, "transport-a"))).toThrow(/delivery mode/iu);
    const db = database(f);
    expect(db.prepare("SELECT COUNT(*) AS value FROM task_coordination_v2_messages").get()).toMatchObject({ value: 0 });
    expect(db.prepare("SELECT COUNT(*) AS value FROM task_coordination_v2_sessions").get()).toMatchObject({ value: 0 });
  });

  it("additively upgrades an actual v2 table with no delivery column, retaining hashes, receipts and replay on reopen", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b"); const c = task(f, "c");
    const request = input(a, b);
    const sent = f.registry.coordinationStore().send(request, context(f, "transport-a"));
    const { targetTaskId: _, ...source } = input(a, b, { idempotencyKey: "legacy-broadcast" });
    const batch = f.registry.coordinationStore().broadcast({ ...source, targetTaskIds: [b.id, c.id] }, context(f, "transport-a"));
    f.registry.close();
    const db = database(f);
    const originalRows = db.prepare("SELECT id, request_hash, created_at, delivered_at, read_at FROM task_coordination_v2_messages ORDER BY id").all();
    db.exec("DROP INDEX task_coordination_v2_messages_piggyback_index; ALTER TABLE task_coordination_v2_messages DROP COLUMN recipient_address_mode; ALTER TABLE task_coordination_v2_messages DROP COLUMN delivery_mode;");
    expect(db.prepare("PRAGMA table_info(task_coordination_v2_messages)").all().some((column) => column.name === "delivery_mode")).toBe(false);
    const reopened = openRegistry(f.databasePath);
    expect(reopened.coordinationStore().send({ ...request, deliveryMode: "pull" }, context(f, "transport-a"))).toMatchObject({ created: false, message: { id: sent.message.id, deliveryMode: "pull" } });
    expect(reopened.coordinationStore().broadcast({ ...source, targetTaskIds: [c.id, b.id], deliveryMode: "pull" }, context(f, "transport-a"))).toMatchObject({ createdCount: 0, correlationId: batch.correlationId });
    expect(db.prepare("SELECT id, request_hash, created_at, delivered_at, read_at FROM task_coordination_v2_messages ORDER BY id").all()).toEqual(originalRows);
    expect(db.prepare("SELECT DISTINCT delivery_mode FROM task_coordination_v2_messages").all()).toEqual([{ delivery_mode: "pull" }]);
    reopened.close();
    const twice = openRegistry(f.databasePath);
    expect(twice.coordinationStore().send({ ...request, deliveryMode: "pull" }, context(f, "transport-a")).created).toBe(false);
    expect(() => twice.coordinationStore().send({ ...request, deliveryMode: "piggyback" }, context(f, "transport-a"))).toThrow(/idempotency/iu);
  });

  it("fails closed on a conflicting delivery-column schema without rewriting history", async () => {
    const f = await fixture(); f.registry.close();
    const db = database(f);
    db.exec("DROP INDEX task_coordination_v2_messages_piggyback_index; ALTER TABLE task_coordination_v2_messages DROP COLUMN delivery_mode; ALTER TABLE task_coordination_v2_messages ADD COLUMN delivery_mode TEXT;");
    const before = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'task_coordination_v2_messages'").get();
    expect(() => openRegistry(f.databasePath)).toThrow(/incompatible schema/iu);
    expect(db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'task_coordination_v2_messages'").get()).toEqual(before);
  });
});
