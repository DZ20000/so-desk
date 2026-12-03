import { expect, it, vi } from "vitest";
import { TaskContinuationService } from "../../packages/control-plane/src/task-continuation-service.js";
import { createCoordinationMcpFixture, primary } from "./fixtures/task-coordination-mcp.js";

it("keeps native binding local while an actual MCP Task and its original human inbox continue to work", async () => {
  const f = await createCoordinationMcpFixture();
  const send = vi.fn(async (attempt: { attemptId: string; target: { kind: "codex" | "chatgpt"; threadId: string; hostId: string | null } }) => ({
    status: "accepted" as const, transport: "native" as const,
    receipt: { attemptId: attempt.attemptId, target: attempt.target, acceptedAt: new Date().toISOString(), evidence: "native-verified-target-tool-success" as const },
  }));
  const worker = new TaskContinuationService({ store: f.registry.continuationStore(), task: id => f.registry.requiredTask(id),
    isAuthoritative: () => true, provider: {
      inspectTarget: async target => ({ target, native: "ready", activity: "idle", verified: true }),
      listTargets: async () => ({ native: "ready", targets: [], nextCursor: null }), sendOnce: send,
    } });
  try {
    worker.activate(); const a = await f.agent("local-boundary");
    const target = { kind: "codex" as const, threadId: "01234567-89ab-cdef-0123-456789abcdef", hostId: "explicit-host" };
    const remoteBind = f.beginCall(a.transportId, "tasks.continuation.bind", { taskId: a.task.id, expectedGeneration: 0, target });
    const raw = await (await remoteBind.response).json() as { error?: unknown; result?: { isError?: boolean } };
    expect(raw.error !== undefined || raw.result?.isError === true).toBe(true);
    expect(worker.status(a.task.id).binding).toBeNull(); expect(send).not.toHaveBeenCalled();
    await worker.bind({ taskId: a.task.id, expectedGeneration: 0, target });
    const savedLink = f.registry.detail(a.task.id).relatedConversations?.[0];
    expect(savedLink).toMatchObject({ kind: "codex", url: "codex://threads/" + target.threadId });
    const nativeRead = primary(await a.call("tasks.get", { taskId: a.task.id, messageLimit: 1 })) as { relatedConversations?: unknown[] };
    expect(nativeRead.relatedConversations).toEqual([savedLink]);
    const spoof = await a.call("tasks.message_send", { taskId: a.task.id, agentId: a.agentId, role: "user", content: "An AI cannot impersonate a local human." });
    expect(spoof.isError).toBe(true); expect(send).not.toHaveBeenCalled();
    const detail = f.registry.addUserMessage(a.task.id, "This is an actual local user continuation.");
    const user = detail.messages.find(message => message.role === "user")!;
    await vi.waitFor(() => expect(worker.status(a.task.id).dispatches[0]?.status).toBe("accepted"));
    expect(send).toHaveBeenCalledTimes(1);
    const inbox = await a.call("system.info"); primary(inbox);
    expect(inbox.structuredContent?.operatorInbox?.entries[0]?.pendingUserMessages).toEqual([expect.objectContaining({ id: user.id, acknowledgedAt: null })]);
    expect(worker.status(a.task.id).dispatches[0]?.receipt?.evidence).toBe("native-verified-target-tool-success");
    await a.call("tasks.heartbeat", { taskId: a.task.id, agentId: a.agentId, acknowledgeThroughSequence: user.sequence });
    expect(f.registry.listMessages({ taskId: a.task.id }).find(message => message.id === user.id)?.acknowledgedAt).toEqual(expect.any(String));
  } finally { await worker.close(); await f.close(); }
});
