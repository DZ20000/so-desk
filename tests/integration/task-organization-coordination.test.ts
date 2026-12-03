import { describe, expect, it } from "vitest";
import { fixture, task, input, context, database, PRINCIPAL } from "./task-coordination-piggyback-fixture.js";

describe("task organization retains coordination evidence", () => {
  it("holds unread and unacknowledged coordination, then archives without modifying delivery or lease receipts", async () => {
    const f = await fixture(), a = task(f, "a"), b = task(f, "b"), store = f.registry.coordinationStore();
    const sent = store.send(input(a, b, { requiresAcknowledgement: true }), context(f, "transport-a"));
    for (const selected of [a, b]) {
      f.registry.updateTask({ taskId: selected.id, agentId: selected.agent.id!, status: "succeeded" }, PRINCIPAL, "transport-" + selected.agent.id);
      f.registry.closeSession(PRINCIPAL, "transport-" + selected.agent.id, "Completed");
    }
    const preview = () => f.registry.organizeTasks({ mode: "preview", operation: "archive", projectId: a.projectId });
    expect(preview().items.every(item => item.reasons.includes("pending-coordination"))).toBe(true);
    const mailbox = { taskId: b.id, sessionId: "mailbox-b", agentId: "b" };
    store.inbox(mailbox, context(f, null));
    expect(preview().items.every(item => item.reasons.includes("pending-coordination"))).toBe(true);
    store.acknowledge({ ...mailbox, messageId: sent.message.id }, context(f, null));
    const approved = preview();
    expect(approved.eligibleTaskIds).toHaveLength(2);
    const db = database(f);
    const messages = db.prepare("SELECT * FROM task_coordination_v2_messages ORDER BY ordinal").all();
    const leases = db.prepare("SELECT * FROM task_agent_session_leases_v1 ORDER BY task_id").all();
    f.registry.organizeTasks({ mode: "apply", operation: "archive", projectId: a.projectId,
      tasks: approved.items.map(item => item.ref) });
    expect(db.prepare("SELECT * FROM task_coordination_v2_messages ORDER BY ordinal").all()).toEqual(messages);
    expect(db.prepare("SELECT * FROM task_agent_session_leases_v1 ORDER BY task_id").all()).toEqual(leases);
    store.inbox(mailbox, context(f, "transport-b"));
    expect(db.prepare("SELECT * FROM task_agent_session_leases_v1 ORDER BY task_id").all()).toEqual(leases);
    expect(store.send(input(a, b, { requiresAcknowledgement: true }), context(f, "transport-a")).created).toBe(false);
    expect(() => store.reply({ sourceTaskId: b.id, sourceSessionId: "mailbox-b", sourceAgentId: "b",
      replyToMessageId: sent.message.id, content: "Do not append to archived history", idempotencyKey: "late-reply" },
      context(f, "transport-b"))).toThrow();
    expect(db.prepare("SELECT * FROM task_coordination_v2_messages ORDER BY ordinal").all()).toEqual(messages);
  });

  it("retains an already saved reply replay but blocks new replies to an archived recipient", async () => {
    const f = await fixture(), a = task(f, "a"), b = task(f, "b"), store = f.registry.coordinationStore();
    const sent = store.send(input(a, b), context(f, "transport-a"));
    const replyInput = { sourceTaskId: b.id, sourceSessionId: "mailbox-b", sourceAgentId: "b",
      replyToMessageId: sent.message.id, content: "Finished answer", requiresAcknowledgement: false, idempotencyKey: "reply" };
    const reply = store.reply(replyInput, context(f, "transport-b"));
    store.inbox({ taskId: a.id, sessionId: "mailbox-a", agentId: "a" }, context(f, "transport-a"));
    for (const selected of [a, b]) {
      f.registry.updateTask({ taskId: selected.id, agentId: selected.agent.id!, status: "succeeded" }, PRINCIPAL, "transport-" + selected.agent.id);
      f.registry.closeSession(PRINCIPAL, "transport-" + selected.agent.id, "Completed");
    }
    const before = f.registry.organizeTasks({ mode: "preview", operation: "archive", projectId: a.projectId });
    expect(before.eligibleTaskIds).toHaveLength(2);
    f.registry.organizeTasks({ mode: "apply", operation: "archive", projectId: a.projectId, tasks: before.items.map(item => item.ref) });
    const replay = store.reply(replyInput, context(f, "transport-b"));
    expect(replay.created).toBe(false); expect(replay.message.id).toBe(reply.message.id);
    expect(f.registry.coordinationInbox(a.id).messages.some(message => message.id === reply.message.id)).toBe(true);
  });

  it("keeps an uncertain continuation dispatch as an archive blocker after unbinding", async () => {
    const f = await fixture();
    const t = f.registry.createTask({ title: "Saved continuation", status: "succeeded", agentId: "a", agentName: "A" },
      PRINCIPAL, f.workspace);
    const continuation = f.registry.continuationStore();
    continuation.bind(t.id, 0, t, { kind: "chatgpt", threadId: "original", hostId: null }, false);
    const message = f.registry.addUserMessage(t.id, "Continue the same goal").messages.at(-1)!;
    const claim = continuation.queue.claim(continuation.queue.due()[0]!);
    expect(claim).not.toBeNull();
    continuation.queue.finish(claim!, { status: "unknown", attemptId: claim!.attemptId, reason: "Delivery is uncertain", transport: "native" });
    f.registry.heartbeat({ taskId: t.id, agentId: "a", acknowledgeThroughSequence: message.sequence }, PRINCIPAL);
    continuation.unbind(t.id, 1);
    const preview = f.registry.organizeTasks({ mode: "preview", operation: "archive", projectId: t.projectId });
    expect(preview.items[0]?.reasons).toEqual(["active-continuation"]);
    expect(preview.eligibleTaskIds).toEqual([]);
  });
});
