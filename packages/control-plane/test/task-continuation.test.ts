import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ConversationContinuationInspection, ConversationContinuationResult } from "@sovereign/gateway/continuation";
import { accepted, deferred, fixture, openRegistry, PRINCIPAL, provider, service, TARGET } from "./task-continuation-fixture.js";

const delivered = async (f: Awaited<ReturnType<typeof fixture>>, count = 1) => {
  await vi.waitFor(() => expect(f.status().dispatches.filter(row => row.status === "accepted")).toHaveLength(count));
};

describe("Local human task conversation continuation", () => {
  it("binds an explicitly verified busy target, reads/discovers without sending, and sends only future human messages", async () => {
    const f = await fixture(); f.save("Saved before any binding.");
    f.native.inspectTarget.mockResolvedValue({ target: TARGET, native: "ready", activity: "busy", verified: true });
    const bound = await f.bind();
    expect(bound).toMatchObject({ generation: 1, availability: "ready", aiwebFallbackConfigured: false, dispatches: [], binding: { target: TARGET, principalId: PRINCIPAL, agentId: "owner", workspaceRoot: f.workspace } });
    expect((await f.worker.listTargets({ taskId: f.task.id, kind: "codex" })).targets[0]).toEqual({ target: TARGET, title: "Fixture conversation", activity: "idle" });
    expect(f.native.sendOnce).not.toHaveBeenCalled();
    const saved = f.save("A new human message."); await delivered(f);
    expect(f.native.sendOnce).toHaveBeenCalledTimes(1);
    const attempt = f.native.sendOnce.mock.calls[0]![0];
    expect(attempt).toMatchObject({ taskId: f.task.id, userMessageId: saved.id, bindingGeneration: 1, target: TARGET, allowAiwebFallback: false });
    expect(attempt.prompt).toContain("A new human message."); expect(attempt.prompt).not.toContain("Saved before any binding.");
    expect(f.registry.listMessages({ taskId: f.task.id }).find(row => row.id === saved.id)?.acknowledgedAt).toBeNull();
    expect(f.status().dispatches[0]?.receipt?.attemptId).toBe(attempt.attemptId);
  });

  it("keeps terminal state, owner and leases intact while delivering a newly saved follow-up", async () => {
    const f = await fixture(); await f.bind();
    f.registry.updateTask({ taskId: f.task.id, agentId: "owner", status: "succeeded" }, PRINCIPAL, "transport-owner");
    const before = f.registry.requiredTask(f.task.id), leases = f.database.prepare("SELECT * FROM task_agent_session_leases_v1").all();
    const saved = f.save(); await delivered(f);
    expect(f.registry.requiredTask(f.task.id)).toMatchObject({ status: "succeeded", completedAt: before.completedAt, agent: before.agent });
    expect(f.database.prepare("SELECT * FROM task_agent_session_leases_v1").all()).toEqual(leases);
    expect(f.registry.listMessages({ taskId: f.task.id }).find(row => row.id === saved.id)?.acknowledgedAt).toBeNull();
    expect(() => f.registry.claimTask({ taskId: f.task.id, agentId: "another", agentName: "Another" }, PRINCIPAL)).toThrow(/Only non-terminal/u);
  });

  it("uses the saved attachment references and immutable request receipt without copying file bytes or replaying saves", async () => {
    const f = await fixture(); await f.bind();
    const path = join(f.workspace, "reference.txt"); await writeFile(path, "Private large-file bytes must stay local.");
    const [attachment] = await f.registry.attachmentStore().prepare(f.task.id, [path]);
    const input = { taskId: f.task.id, content: "Read my reference.", requestId: randomUUID(), attachmentIds: [attachment!.id] };
    const first = await f.registry.addUserMessageWithAttachments(input); await delivered(f);
    const repeat = await f.registry.addUserMessageWithAttachments(input);
    expect(repeat.messages.filter(row => row.role === "user")).toEqual(first.messages.filter(row => row.role === "user"));
    expect(f.native.sendOnce).toHaveBeenCalledTimes(1);
    const prompt = f.native.sendOnce.mock.calls[0]![0].prompt;
    expect(prompt).toContain(attachment!.id); expect(prompt).toContain(path.replaceAll("\\", "\\\\"));
    expect(prompt).not.toContain("Private large-file bytes must stay local.");
    await f.registry.addUserMessageWithAttachments({ ...input, requestId: randomUUID(), attachmentIds: [] }); await delivered(f, 2);
    expect(new Set(f.native.sendOnce.mock.calls.map(([attempt]) => attempt.userMessageId)).size).toBe(2);
    const columns = f.database.prepare("PRAGMA table_info(task_continuation_dispatches_v1)").all().map(row => row.name);
    expect(columns).not.toContain("content"); expect(columns).not.toContain("prompt");
  });

  it("rolls back both the human save and dispatch when its same-transaction queue append fails", async () => {
    const f = await fixture(); await f.bind();
    f.database.exec("CREATE TRIGGER reject_continuation BEFORE INSERT ON task_continuation_dispatches_v1 BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END;");
    expect(() => f.save("Must roll back.")).toThrow(/fixture rollback/u);
    await Promise.resolve();
    expect(f.registry.listMessages({ taskId: f.task.id }).filter(row => row.role === "user")).toEqual([]);
    expect(f.status().dispatches).toEqual([]); expect(f.native.sendOnce).not.toHaveBeenCalled();
  });

  it("does not trigger on assistant, advisory coordination, heartbeat or generic task changes", async () => {
    const f = await fixture(); await f.bind();
    const source = f.registry.createTask({ projectRoot: f.workspace, title: "Other AI", agentId: "source", agentName: "Source" }, PRINCIPAL, f.workspace, "agent", "transport-source");
    f.registry.addAgentMessage(f.task.id, "Agent progress.", "assistant", "owner", undefined, PRINCIPAL, "transport-owner");
    f.registry.heartbeat({ taskId: f.task.id, agentId: "owner", currentStep: "Working" }, PRINCIPAL, "transport-owner");
    f.registry.coordinationStore().send({ sourceTaskId: source.id, sourceSessionId: "source-mail", sourceAgentId: "source", targetTaskId: f.task.id,
      content: "Advisory only.", idempotencyKey: "advisory", deliveryMode: "piggyback" }, { principalId: PRINCIPAL, sessionId: "transport-source", workspaceRoot: f.workspace });
    await Promise.resolve();
    expect(f.status().dispatches).toEqual([]); expect(f.native.sendOnce).not.toHaveBeenCalled();
  });

  it("requires exact target verification and a current generation without inferring any title or owner", async () => {
    const f = await fixture();
    f.native.inspectTarget.mockResolvedValueOnce({ target: { ...TARGET, threadId: "different" }, native: "ready", activity: "idle", verified: true });
    await expect(f.bind()).rejects.toMatchObject({ code: "POLICY_DENIED" });
    expect(f.status().generation).toBe(0); expect(f.native.sendOnce).not.toHaveBeenCalled();
    await f.bind();
    await expect(f.worker.bind({ taskId: f.task.id, expectedGeneration: 0, target: TARGET })).rejects.toMatchObject({ code: "STALE_HASH" });
    await expect(f.worker.bind({ taskId: f.task.id, expectedGeneration: 1, target: { ...TARGET, hostId: null } })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    const gate = deferred<ConversationContinuationInspection>(); f.native.inspectTarget.mockReturnValueOnce(gate.promise);
    const binding = f.worker.bind({ taskId: f.task.id, expectedGeneration: 1, target: { ...TARGET, threadId: "new" } });
    f.registry.unassignTask({ taskId: f.task.id, agentId: "owner" }, PRINCIPAL);
    gate.resolve({ target: { ...TARGET, threadId: "new" }, native: "ready", activity: "idle", verified: true });
    await expect(binding).rejects.toMatchObject({ code: "POLICY_DENIED" });
    expect(f.status()).toMatchObject({ generation: 1, availability: "stale" });
  });

  it("stops a queued message after owner changes and never transfers its old binding to a new owner", async () => {
    const f = await fixture(); await f.bind(); f.worker.suspend(); f.save();
    f.registry.unassignTask({ taskId: f.task.id, agentId: "owner" }, PRINCIPAL);
    f.registry.claimTask({ taskId: f.task.id, expectedCurrentAgentId: null, agentId: "next-owner", agentName: "Next" }, PRINCIPAL, "transport-next");
    f.worker.activate();
    await vi.waitFor(() => expect(f.status().dispatches[0]).toMatchObject({ status: "superseded", reason: "owner-or-workspace-changed" }));
    expect(f.status().availability).toBe("stale"); expect(f.native.sendOnce).not.toHaveBeenCalled();
  });

  it("supersedes old queued generations on local rebind and routes only a subsequent message to the selected thread", async () => {
    let allowed = true; const f = await fixture({ authoritative: () => allowed }); await f.bind();
    allowed = false; const old = f.save(); await Promise.resolve(); allowed = true;
    const next = { ...TARGET, threadId: "next-conversation" }; await f.bind(next);
    expect(f.status().dispatches.find(row => row.userMessageId === old.id)).toMatchObject({ status: "superseded", bindingGeneration: 1 });
    f.save("Only this new message."); await delivered(f);
    expect(f.native.sendOnce).toHaveBeenCalledTimes(1); expect(f.native.sendOnce.mock.calls[0]![0]).toMatchObject({ target: next, bindingGeneration: 2 });
    expect(f.worker.unbind({ taskId: f.task.id, expectedGeneration: 2 })).toMatchObject({ generation: 3, binding: null, availability: "unbound" });
    f.save("Saved while unbound."); await Promise.resolve(); expect(f.native.sendOnce).toHaveBeenCalledTimes(1);
  });

  it("routes concurrent Tasks under one principal only to their explicitly selected conversations", async () => {
    const f = await fixture(); await f.bind();
    const other = f.registry.createTask({ projectRoot: f.workspace, title: "Same title is not routing", agentId: "other-owner", agentName: "Other" },
      PRINCIPAL, f.workspace, "agent", "other-session");
    const secondTarget = { ...TARGET, threadId: "other-thread", hostId: "other-host" };
    await f.worker.bind({ taskId: other.id, expectedGeneration: 0, target: secondTarget });
    f.save("First conversation only."); f.registry.addUserMessage(other.id, "Second conversation only.");
    await vi.waitFor(() => expect(f.native.sendOnce).toHaveBeenCalledTimes(2));
    const attempts = f.native.sendOnce.mock.calls.map(([attempt]) => attempt);
    expect(attempts.find(attempt => attempt.taskId === f.task.id)).toMatchObject({ target: TARGET });
    expect(attempts.find(attempt => attempt.taskId === other.id)).toMatchObject({ target: secondTarget });
    expect(attempts.find(attempt => attempt.taskId === other.id)!.prompt).not.toContain("First conversation only.");
    expect(attempts.find(attempt => attempt.taskId === f.task.id)!.prompt).not.toContain("Second conversation only.");
  });

  it("drops native wake-up once the real human message was acknowledged", async () => {
    const f = await fixture(); await f.bind(); f.worker.suspend(); const message = f.save();
    f.registry.heartbeat({ taskId: f.task.id, agentId: "owner", acknowledgeThroughSequence: message.sequence }, PRINCIPAL, "transport-owner");
    f.worker.activate();
    await vi.waitFor(() => expect(f.status().dispatches[0]).toMatchObject({ status: "superseded", reason: "user-message-acknowledged" }));
    expect(f.native.sendOnce).not.toHaveBeenCalled();
  });

  it("claims once across consumers, persists uncertain crashes, and never replays a claimed row on restart", async () => {
    const f = await fixture(); await f.bind(); f.worker.suspend(); f.save();
    const queue = f.registry.continuationStore().queue, candidate = queue.due()[0]!;
    expect(queue.claim(candidate)?.attemptId).toEqual(expect.any(String)); expect(queue.claim(candidate)).toBeNull();
    await f.worker.close(); f.registry.close();
    const registry = openRegistry(f.databasePath), native = provider(), restarted = service(registry, native);
    await Promise.resolve();
    expect(restarted.status(f.task.id).dispatches[0]?.status).toBe("claimed"); expect(native.sendOnce).not.toHaveBeenCalled();
    expect(() => restarted.retry({ taskId: f.task.id, userMessageId: candidate.user_message_id, expectedGeneration: 1 })).toThrow(/uncertain deliveries/u);
  });

  it.each(["unknown", "wrong-receipt"])("does not replay %s delivery or grant AI-read acknowledgement", async kind => {
    const f = await fixture(); await f.bind();
    f.native.sendOnce.mockImplementation(async attempt => kind === "unknown"
      ? { status: "unknown", transport: "native", attemptId: attempt.attemptId, reason: "Reply missing after send" }
      : { status: "accepted", transport: "native", receipt: { attemptId: attempt.attemptId, target: { ...TARGET, threadId: "wrong" }, acceptedAt: new Date().toISOString(), evidence: "native-verified-target-tool-success" } });
    const saved = f.save(); await vi.waitFor(() => expect(f.status().dispatches[0]?.status).toBe("unknown"));
    expect(() => f.worker.retry({ taskId: f.task.id, userMessageId: saved.id, expectedGeneration: 1 })).toThrow(/uncertain deliveries/u);
    expect(f.status().dispatches[0]?.nextCheckAt).toBeNull(); expect(f.native.sendOnce).toHaveBeenCalledTimes(1);
    expect(f.registry.listMessages({ taskId: f.task.id }).find(row => row.id === saved.id)?.acknowledgedAt).toBeNull();
  });

  it("returns from saving before native completion and cancels an in-flight old binding without replay", async () => {
    const f = await fixture(); await f.bind(); const pending = deferred<ConversationContinuationResult>();
    f.native.sendOnce.mockReturnValue(pending.promise); const message = f.save();
    expect(message.content).toBe("Continue this original task.");
    await vi.waitFor(() => expect(f.status().dispatches[0]?.status).toBe("claimed"));
    const signal = f.native.sendOnce.mock.calls[0]![1]!.signal!;
    f.worker.unbind({ taskId: f.task.id, expectedGeneration: 1 });
    await vi.waitFor(() => expect(f.status().dispatches[0]).toMatchObject({ status: "unknown", transport: null }));
    expect(signal.aborted).toBe(true);
    pending.resolve(accepted(f.native.sendOnce.mock.calls[0]![0])); await Promise.resolve();
    expect(f.status().dispatches[0]?.status).toBe("unknown"); expect(f.native.sendOnce).toHaveBeenCalledTimes(1);
  });
});
