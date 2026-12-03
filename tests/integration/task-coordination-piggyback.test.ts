import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { TaskCoordinationStore } from "../../packages/control-plane/src/task-coordination-store.js";
import { context, database, fixture, input, NOW, PRINCIPAL, task } from "./task-coordination-piggyback-fixture.js";

describe("automatic coordination delivery for exact authenticated sessions", () => {
  it("isolates concurrent same-principal transports and excludes pull mail", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b"); const c = task(f, "c");
    const store = f.registry.coordinationStore();
    const automatic = store.send(input(a, b, { deliveryMode: "piggyback" }), context(f, "transport-a"));
    const silent = store.send(input(a, b, { idempotencyKey: "silent" }), context(f, "transport-a"));
    const other = store.send(input(a, c, { deliveryMode: "piggyback", idempotencyKey: "other" }), context(f, "transport-a"));
    expect(store.piggybackForSession(context(f, null))).toBeNull();
    expect(store.piggybackForSession(context(f, "unbound"))).toBeNull();
    expect(store.piggybackForSession(context(f, "mailbox-b"))).toBeNull();
    expect(store.piggybackForSession(context(f, "transport-b", "another-principal"))).toBeNull();
    const bPage = store.piggybackForSession(context(f, "transport-b"));
    expect(bPage).toMatchObject({ schemaVersion: "scr.task-coordination-piggyback/v1", advisory: true, taskId: b.id, sessionId: "transport-b", pendingCount: 1, truncated: false });
    expect(bPage?.messages.map((message) => message.id)).toEqual([automatic.message.id]);
    expect(bPage?.messages[0]).toMatchObject({ deliveryMode: "piggyback", deliveryState: "read", acknowledgedAt: null,
      recipient: { taskId: b.id, deliveredSessionId: "transport-b", deliveredAgentId: "b" } });
    expect(store.piggybackForSession(context(f, "transport-c"))?.messages.map((message) => message.id)).toEqual([other.message.id]);
    expect(database(f).prepare("SELECT delivered_at, read_at FROM task_coordination_v2_messages WHERE id = ?").get(silent.message.id)).toEqual({ delivered_at: null, read_at: null });
  });

  it("does not mutate operator messages, Task state, lease bindings or mailbox bindings", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b");
    f.registry.addUserMessage(b.id, "A real local operator message stays separate.");
    const store = f.registry.coordinationStore();
    store.send(input(a, b, { deliveryMode: "piggyback" }), context(f, "transport-a"));
    const db = database(f);
    const snapshot = () => ["tasks", "task_messages", "task_agent_session_leases_v1", "task_coordination_v2_sessions", "task_coordination_v2_cursors"]
      .map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
    const before = snapshot();
    const userInbox = f.registry.inboxForPrincipal(PRINCIPAL);
    store.piggybackForSession(context(f, "transport-b"));
    expect(snapshot()).toEqual(before);
    expect(f.registry.inboxForPrincipal(PRINCIPAL)).toEqual(userInbox);
  });

  it("repeats read mail until explicit acknowledgement and preserves its first delivery identity", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b");
    const store = f.registry.coordinationStore();
    const sent = store.send(input(a, b, { deliveryMode: "piggyback" }), context(f, "transport-a"));
    const first = store.piggybackForSession(context(f, "transport-b"));
    expect(store.piggybackForSession(context(f, "transport-b"))).toEqual(first);
    f.registry.heartbeat({ taskId: b.id, agentId: "b" }, PRINCIPAL, "second-transport-b");
    expect(store.piggybackForSession(context(f, "second-transport-b"))?.messages[0]?.recipient.deliveredSessionId).toBe("transport-b");
    store.acknowledge({ taskId: b.id, agentId: "b", sessionId: "logical-b", messageId: sent.message.id }, context(f, "transport-b"));
    expect(store.piggybackForSession(context(f, "transport-b"))).toBeNull();
    expect(store.piggybackForSession(context(f, "second-transport-b"))).toBeNull();
  });

  it("delivers a no-ack notice once even when the remaining pending count is zero", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b");
    const store = f.registry.coordinationStore();
    const sent = store.send(input(a, b, { kind: "notice", deliveryMode: "piggyback" }), context(f, "transport-a"));
    const page = store.piggybackForSession(context(f, "transport-b"));
    expect(page).toMatchObject({ pendingCount: 0, truncated: false, messages: [{ id: sent.message.id, requiresAcknowledgement: false, acknowledgedAt: null, deliveryState: "read" }] });
    expect(store.piggybackForSession(context(f, "transport-b"))).toBeNull();
  });

  it("stops repeated delivery after cancellation or expiry without fabricating acknowledgement", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b");
    const store = f.registry.coordinationStore();
    const cancelled = store.send(input(a, b, { deliveryMode: "piggyback" }), context(f, "transport-a"));
    const expires = store.send(input(a, b, { deliveryMode: "piggyback", idempotencyKey: "expires", expiresAt: "2026-11-25T01:00:01.000Z" }), context(f, "transport-a"));
    expect(store.piggybackForSession(context(f, "transport-b"))?.messages).toHaveLength(2);
    store.cancel({ sourceTaskId: a.id, sourceSessionId: "logical-a", sourceAgentId: "a", messageId: cancelled.message.id }, context(f, "transport-a"));
    vi.setSystemTime(new Date("2026-11-25T01:00:02.000Z"));
    expect(store.piggybackForSession(context(f, "transport-b"))).toBeNull();
    expect(database(f).prepare("SELECT acknowledged_at FROM task_coordination_v2_messages WHERE id IN (?, ?)").all(cancelled.message.id, expires.message.id)).toEqual([{ acknowledged_at: null }, { acknowledged_at: null }]);
  });

  it("fails closed for ambiguous, expired, closed, inferred and terminal bindings", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b");
    const store = f.registry.coordinationStore();
    const sent = store.send(input(a, b, { deliveryMode: "piggyback" }), context(f, "transport-a"));
    task(f, "inferred", "transport-b", PRINCIPAL, f.workspace, "inferred");
    expect(store.piggybackForSession(context(f, "transport-b"))?.messages).toHaveLength(1);
    task(f, "ambiguous", "transport-b");
    expect(store.piggybackForSession(context(f, "transport-b"))).toBeNull();
    f.registry.heartbeat({ taskId: b.id, agentId: "b" }, PRINCIPAL, "only-b");
    expect(store.piggybackForSession(context(f, "only-b"))?.messages[0]?.id).toBe(sent.message.id);
    f.registry.closeSession(PRINCIPAL, "only-b", "test-closed", NOW);
    expect(store.piggybackForSession(context(f, "only-b"))).toBeNull();
    f.registry.heartbeat({ taskId: b.id, agentId: "b" }, PRINCIPAL, "expiring-b");
    vi.setSystemTime(new Date("2026-11-25T01:05:00.000Z"));
    expect(store.piggybackForSession(context(f, "expiring-b"))).toBeNull();
    vi.setSystemTime(new Date(NOW));
    f.registry.updateTask({ taskId: b.id, agentId: "b", status: "succeeded" }, PRINCIPAL, "transport-b");
    expect(store.piggybackForSession(context(f, "expiring-b"))).toBeNull();
  });

  it("does not route a stale lease after current ownership or principal changes", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b");
    const store = f.registry.coordinationStore();
    const sent = store.send(input(a, b, { deliveryMode: "piggyback" }), context(f, "transport-a"));
    const db = database(f);
    db.prepare("UPDATE tasks SET agent_id = 'replacement-agent' WHERE id = ?").run(b.id);
    expect(store.piggybackForSession(context(f, "transport-b"))).toBeNull();
    db.prepare("UPDATE tasks SET agent_id = 'b', principal_id = 'replacement-principal' WHERE id = ?").run(b.id);
    expect(store.piggybackForSession(context(f, "transport-b"))).toBeNull();
    expect(db.prepare("SELECT delivered_at FROM task_coordination_v2_messages WHERE id = ?").get(sent.message.id)).toEqual({ delivered_at: null });
  });

  it("requires the uniquely bound Task to remain inside the trusted workspace", async () => {
    const f = await fixture();
    const outside = join(f.root, "other-workspace"); await mkdir(outside);
    const outsideFixture = { ...f, workspace: outside };
    const a = task(outsideFixture, "a", "outside-a");
    const b = task(outsideFixture, "b", "outside-b");
    const store = f.registry.coordinationStore();
    const sent = store.send(input(a, b, { deliveryMode: "piggyback" }), { ...context(f, "outside-a"), workspaceRoot: outside });
    expect(store.piggybackForSession(context(f, "outside-b"))).toBeNull();
    expect(database(f).prepare("SELECT read_at FROM task_coordination_v2_messages WHERE id = ?").get(sent.message.id)).toEqual({ read_at: null });
    expect(store.piggybackForSession({ ...context(f, "outside-b"), workspaceRoot: outside })?.messages[0]?.id).toBe(sent.message.id);
  });

  it("budgets the final envelope in UTF-8 before touching messages that do not fit", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b");
    const store = f.registry.coordinationStore();
    const first = store.send(input(a, b, { deliveryMode: "piggyback", content: "协".repeat(8_000) }), context(f, "transport-a"));
    const second = store.send(input(a, b, { deliveryMode: "piggyback", content: "同".repeat(8_000), idempotencyKey: "second" }), context(f, "transport-a"));
    const summary = store.piggybackForSession(context(f, "transport-b"), { maxBytes: 1_024 });
    expect(summary).toMatchObject({ messages: [], pendingCount: 2, truncated: true });
    expect(database(f).prepare("SELECT read_at FROM task_coordination_v2_messages ORDER BY ordinal").all()).toEqual([{ read_at: null }, { read_at: null }]);
    const page = store.piggybackForSession(context(f, "transport-b"));
    expect(page?.messages.map((message) => message.id)).toEqual([first.message.id]);
    expect(page).toMatchObject({ pendingCount: 2, truncated: true });
    expect(Buffer.byteLength(JSON.stringify(page), "utf8")).toBeLessThanOrEqual(32_768);
    expect(database(f).prepare("SELECT delivered_at, read_at FROM task_coordination_v2_messages WHERE id = ?").get(second.message.id)).toEqual({ delivered_at: null, read_at: null });
    expect(store.piggybackForSession(context(f, "transport-b"), { maxBytes: 1 })).toBeNull();
  });

  it("caps pages at eight and advances only after explicit acknowledgement", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b");
    const store = f.registry.coordinationStore();
    for (let index = 0; index < 9; index++) store.send(input(a, b, { deliveryMode: "piggyback", idempotencyKey: `message-${index}` }), context(f, "transport-a"));
    const page = store.piggybackForSession(context(f, "transport-b"));
    expect(page).toMatchObject({ pendingCount: 9, truncated: true });
    expect(page?.messages).toHaveLength(8);
    store.acknowledgeThrough({ taskId: b.id, agentId: "b", sessionId: "logical-b", throughSequence: page!.messages.at(-1)!.recipientSequence }, context(f, "transport-b"));
    expect(store.piggybackForSession(context(f, "transport-b"))).toMatchObject({ pendingCount: 1, truncated: false, messages: [{ recipientSequence: 9 }] });
  });

  it("rolls back every receipt if a later delivery update fails", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b");
    const store = f.registry.coordinationStore();
    store.send(input(a, b, { deliveryMode: "piggyback" }), context(f, "transport-a"));
    store.send(input(a, b, { deliveryMode: "piggyback", idempotencyKey: "second" }), context(f, "transport-a"));
    const db = database(f);
    db.exec("CREATE TRIGGER reject_second_piggyback BEFORE UPDATE OF read_at ON task_coordination_v2_messages WHEN NEW.recipient_sequence = 2 BEGIN SELECT RAISE(ABORT, 'delivery update failed'); END;");
    expect(() => store.piggybackForSession(context(f, "transport-b"))).toThrow(/delivery update failed/iu);
    expect(db.prepare("SELECT delivered_at, delivered_session_id, read_at FROM task_coordination_v2_messages ORDER BY ordinal").all()).toEqual([
      { delivered_at: null, delivered_session_id: null, read_at: null }, { delivered_at: null, delivered_session_id: null, read_at: null },
    ]);
  });

  it("does not lose a committed no-ack message when a change subscriber throws", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b");
    const sent = f.registry.coordinationStore().send(input(a, b, { deliveryMode: "piggyback", kind: "notice" }), context(f, "transport-a"));
    const store = new TaskCoordinationStore(database(f), { onChanged: () => { throw new Error("subscriber failed"); } });
    expect(store.piggybackForSession(context(f, "transport-b"))).toMatchObject({ pendingCount: 0, messages: [{ id: sent.message.id }] });
    expect(store.piggybackForSession(context(f, "transport-b"))).toBeNull();
  });
});

it("applies whole-response fits inside the receipt transaction and leaves omitted no-ACK mail pending", async () => {
  const f = await fixture(), sender = task(f, "sender"), recipient = task(f, "recipient");
  const store = f.registry.coordinationStore(), sent = [];
  for (let i = 0; i < 3; i++) sent.push(store.send(input(sender, recipient, {
    kind: "notice", deliveryMode: "piggyback", idempotencyKey: "budget-" + i, content: "Complete message " + i,
  }), context(f, "transport-sender")).message.id);
  const fits = (value: unknown) => (value as { messages: readonly unknown[] }).messages.length <= 1;
  const first = store.piggybackForSession(context(f, "transport-recipient"), { fits })!;
  expect(first.messages.map(message => message.id)).toEqual(sent.slice(0, 1));
  expect(first).toMatchObject({ pendingCount: 2, truncated: true });
  const omitted = database(f).prepare("SELECT delivered_at, read_at FROM task_coordination_v2_messages WHERE id IN (?, ?)").all(sent[1]!, sent[2]!);
  expect(omitted).toEqual([{ delivered_at: null, read_at: null }, { delivered_at: null, read_at: null }]);
  const second = store.piggybackForSession(context(f, "transport-recipient"), { fits })!;
  const third = store.piggybackForSession(context(f, "transport-recipient"), { fits })!;
  expect([...first.messages, ...second.messages, ...third.messages].map(message => message.id)).toEqual(sent);
  expect(store.piggybackForSession(context(f, "transport-recipient"))).toBeNull();
});

it("rolls back receipts if final mapped coordination bytes no longer fit", async () => {
  const f = await fixture(), sender = task(f, "sender"), recipient = task(f, "recipient"), store = f.registry.coordinationStore();
  const sent = store.send(input(sender, recipient, { kind: "notice", deliveryMode: "piggyback" }), context(f, "transport-sender"));
  let calls = 0;
  expect(() => store.piggybackForSession(context(f, "transport-recipient"), { fits: () => ++calls < 3 })).toThrow();
  expect(database(f).prepare("SELECT delivered_at, read_at FROM task_coordination_v2_messages WHERE id = ?").get(sent.message.id))
    .toEqual({ delivered_at: null, read_at: null });
  const none = store.piggybackForSession(context(f, "transport-recipient"), { fits: value => (value as { messages: readonly unknown[] }).messages.length === 0 })!;
  expect(none).toMatchObject({ messages: [], pendingCount: 1, truncated: true });
  expect(store.piggybackForSession(context(f, "transport-recipient"))?.messages[0]?.id).toBe(sent.message.id);
});
