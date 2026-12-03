import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopTaskCreateInput, DesktopTaskSummary } from "../../packages/control-plane-contract/src/index.js";
import { TaskRegistry } from "../../packages/control-plane/src/task-registry.js";
import { recordTaskToolExecutionStart } from "../../packages/control-plane/src/task-tool-execution-evidence.js";
import { fixture } from "./task-registry-fixture.js";

type Fixture = Awaited<ReturnType<typeof fixture>>;
const principal = "organization-principal";
const now = Date.parse("2026-11-26T06:00:00.000Z");
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now); });
function create(f: Fixture, title: string, input: Partial<DesktopTaskCreateInput> = {}) {
  return f.registry.createTask({ title, status: "succeeded", agentId: "owner", agentName: "Owner",
    idempotencyKey: title, ...input }, principal, f.workspace, "agent", "transport");
}
function ref(f: Fixture, id: string) {
  return { taskId: id, expectedUpdatedAt: f.registry.requiredTask(id).updatedAt };
}
function archive(f: Fixture, tasks: readonly DesktopTaskSummary[]) {
  return f.registry.organizeTasks({ mode: "apply", operation: "archive", projectId: tasks[0]!.projectId,
    tasks: tasks.map(task => ref(f, task.id)) });
}
function preview(f: Fixture, projectId: string) {
  return f.registry.organizeTasks({ mode: "preview", operation: "archive", projectId });
}

describe("trusted workbench task organization", () => {
  it("previews the complete project beyond the first 64 and applies only the explicit eligible identities", async () => {
    const f = await fixture();
    const done = Array.from({ length: 70 }, (_, i) => create(f, "done-" + i));
    const running = create(f, "running", { status: "running" });
    const pending = create(f, "pending");
    f.registry.addUserMessage(pending.id, "Keep this instruction unread.");
    const inferred = f.registry.createTask({ title: "Automatic activity", status: "succeeded" },
      principal, f.workspace, "inferred");
    const beforeRevision = f.registry.snapshot().revision, changes = f.changes.length;
    const result = preview(f, done[0]!.projectId);
    expect(result.examinedTaskCount).toBe(73);
    expect(new Set(result.eligibleTaskIds)).toEqual(new Set(done.map(task => task.id)));
    expect(result.items.find(item => item.ref.taskId === running.id)?.reasons).toContain("not-terminal");
    expect(result.items.find(item => item.ref.taskId === inferred.id)?.reasons).toContain("inferred-activity");
    expect(result.items.find(item => item.ref.taskId === pending.id)?.reasons).toContain("pending-user-messages");
    expect(result.appliedTaskIds).toEqual([]);
    expect(f.changes).toHaveLength(changes);
    expect(f.registry.snapshot().revision).toBe(beforeRevision);
    const selected = result.items.filter(item => done.slice(0, 2).some(task => task.id === item.ref.taskId));
    const applied = f.registry.organizeTasks({ mode: "apply", operation: "archive", projectId: result.projectId,
      tasks: selected.map(item => item.ref) });
    expect(new Set(applied.appliedTaskIds)).toEqual(new Set(done.slice(0, 2).map(task => task.id)));
    expect(f.registry.snapshot().totalTaskCount).toBe(71);
    expect(f.registry.snapshot(0, 100, "archived").totalTaskCount).toBe(2);
    expect(f.registry.requiredTask(pending.id).unreadUserMessageCount).toBe(1);
  });

  it("preserves identity, history and ACK; rejects new work until explicit restore and reuses the original idempotency key", async () => {
    const f = await fixture(), task = create(f, "one-user-goal");
    const request = { taskId: task.id, content: "Saved once", attachmentIds: [], requestId: randomUUID() };
    const saved = await f.registry.addUserMessageWithAttachments(request);
    f.registry.heartbeat({ taskId: task.id, agentId: "owner",
      acknowledgeThroughSequence: saved.newestMessageSequence! }, principal, "transport");
    const before = f.registry.detail(task.id);
    archive(f, [task]);
    const archived = f.registry.detail(task.id);
    expect(archived.task).toMatchObject({ id: before.task.id, status: before.task.status,
      agent: before.task.agent, completedAt: before.task.completedAt, unreadUserMessageCount: before.task.unreadUserMessageCount });
    expect(archived.messages).toEqual(before.messages);
    expect(archived.task.archivedAt).toEqual(expect.any(String));
    expect(archived.task.updatedAt).not.toBe(before.task.updatedAt);
    expect((await f.registry.addUserMessageWithAttachments(request)).messages).toEqual(before.messages);
    const rejected = [
      () => f.registry.addUserMessage(task.id, "Must not append"),
      () => f.registry.addAgentMessage(task.id, "Must not append", "assistant", "owner", undefined, principal, "transport"),
      () => f.registry.updateTask({ taskId: task.id, agentId: "owner", status: "running" }, principal, "transport"),
      () => f.registry.heartbeat({ taskId: task.id, agentId: "owner", status: "running" }, principal, "transport"),
      () => create(f, "one-user-goal"),
      () => f.registry.continuationStore().bind(task.id, 0, task,
        { kind: "chatgpt", threadId: "original-conversation", hostId: null }, false),
    ];
    for (const action of rejected) expect(action).toThrowError(expect.objectContaining({ code: "POLICY_DENIED" }));
    await expect(f.registry.addUserMessageWithAttachments({ ...request, requestId: randomUUID() }))
      .rejects.toMatchObject({ code: "POLICY_DENIED" });
    expect(f.registry.snapshot(0, 100, "all").totalTaskCount).toBe(1);
    expect(f.registry.detail(task.id).messages).toEqual(before.messages);
    f.registry.organizeTasks({ mode: "apply", operation: "restore", projectId: task.projectId, tasks: [ref(f, task.id)] });
    expect(f.registry.requiredTask(task.id)).toMatchObject({ status: "succeeded", archivedAt: null, mergedIntoTaskId: null });
    expect(create(f, "one-user-goal").id).toBe(task.id);
    expect(f.registry.addUserMessage(task.id, "Explicitly restored follow-up").task.unreadUserMessageCount).toBe(1);
  });

  it("rejects the entire batch after one version changes without acknowledging the new message", async () => {
    const f = await fixture(), a = create(f, "a"), b = create(f, "b");
    const before = preview(f, a.projectId);
    vi.setSystemTime(now + 10);
    f.registry.addUserMessage(b.id, "New operator direction");
    expect(() => f.registry.organizeTasks({ mode: "apply", operation: "archive", projectId: a.projectId,
      tasks: before.items.map(item => item.ref) })).toThrowError(expect.objectContaining({ code: "STALE_HASH" }));
    expect(f.registry.requiredTask(a.id).archivedAt).toBeNull();
    expect(f.registry.requiredTask(b.id)).toMatchObject({ archivedAt: null, unreadUserMessageCount: 1 });
    expect(f.registry.detail(b.id).messages.at(-1)?.acknowledgedAt).toBeNull();
  });

  it("rechecks execution blockers under the write lock even when versions have not changed", async () => {
    const f = await fixture(), a = create(f, "a"), b = create(f, "b");
    const before = preview(f, a.projectId);
    expect(() => f.registry.organizeTasks({ mode: "apply", operation: "archive", projectId: a.projectId,
      tasks: before.items.map(item => item.ref) }, id => id === b.id))
      .toThrowError(expect.objectContaining({ code: "POLICY_DENIED" }));
    expect(f.registry.snapshot().totalTaskCount).toBe(2);
    expect(f.registry.snapshot(0, 100, "archived").totalTaskCount).toBe(0);
  });

  it.each(["update", "heartbeat"] as const)("fences a stale %s that was prepared before archive committed", async method => {
    const f = await fixture(), task = create(f, "stale");
    archive(f, [task]);
    const stale = vi.spyOn(f.registry, "requiredTask").mockReturnValue(task);
    try {
      const input = { taskId: task.id, agentId: "owner", status: "running" as const };
      expect(() => method === "update" ? f.registry.updateTask(input, principal) : f.registry.heartbeat(input, principal))
        .toThrowError(expect.objectContaining({ code: "POLICY_DENIED" }));
    } finally { stale.mockRestore(); }
    expect(f.registry.requiredTask(task.id)).toMatchObject({ status: "succeeded", archivedAt: expect.any(String) });
  });


  it("fences an unassignment prepared before completion and archive", async () => {
    const f = await fixture(), task = create(f, "stale-unassign", { status: "running" });
    f.registry.updateTask({ taskId: task.id, agentId: "owner", status: "succeeded" }, principal, "transport");
    f.registry.closeSession(principal, "transport", "Completed");
    archive(f, [task]);
    const stale = vi.spyOn(f.registry, "requiredTask").mockReturnValue(task);
    try {
      expect(() => f.registry.unassignTask({ taskId: task.id, agentId: "owner" }, principal))
        .toThrowError(expect.objectContaining({ code: "POLICY_DENIED" }));
    } finally { stale.mockRestore(); }
    expect(f.registry.requiredTask(task.id)).toMatchObject({ archivedAt: expect.any(String), status: "succeeded",
      agent: { id: "owner", name: "Owner" } });
  });

  it("holds stale-but-live leases, then archives after real session closure without changing lease history", async () => {
    const f = await fixture(), task = create(f, "live", { status: "running" });
    f.registry.updateTask({ taskId: task.id, agentId: "owner", status: "succeeded" }, principal, "transport");
    vi.setSystemTime(now + 60_000);
    expect(f.registry.requiredTask(task.id).agent.presence).toBe("stale");
    expect(preview(f, task.projectId).items[0]?.reasons).toContain("live-session");
    f.registry.closeSession(principal, "transport", "Fixture session completed");
    const observer = new DatabaseSync(f.databasePath, { readOnly: true });
    try {
      const sql = "SELECT * FROM task_agent_session_leases_v1 WHERE task_id = ?";
      const leases = observer.prepare(sql).all(task.id);
      archive(f, [task]);
      expect(observer.prepare(sql).all(task.id)).toEqual(leases);
    } finally { observer.close(); }
  });

  it("does not recreate an archived terminal task lease when the database reopens", async () => {
    const f = await fixture(), task = create(f, "no-lease");
    archive(f, [task]); f.registry.close();
    const reopened = new TaskRegistry({ databasePath: f.databasePath });
    const observer = new DatabaseSync(f.databasePath, { readOnly: true });
    try {
      expect(observer.prepare("SELECT COUNT(*) AS count FROM task_agent_session_leases_v1 WHERE task_id = ?").get(task.id))
        .toMatchObject({ count: 0 });
      expect(reopened.touchSessionActivity(principal, "transport")).toEqual([]);
      expect(reopened.requiredTask(task.id)).toMatchObject({ archivedAt: expect.any(String), status: "succeeded" });
    } finally { observer.close(); reopened.close(); }
  });

  it("holds durable pending tool work and live continuation, with no task mutation during preview", async () => {
    const f = await fixture(), task = create(f, "tool");
    const db = new DatabaseSync(f.databasePath);
    try { recordTaskToolExecutionStart(db, task.id, { activityId: "pending-run", sessionId: "transport",
      toolName: "terminal.exec", startedAt: new Date().toISOString() }); } finally { db.close(); }
    expect(preview(f, task.projectId).items[0]?.reasons).toContain("active-work");
    const bound = create(f, "bound");
    f.registry.continuationStore().bind(bound.id, 0, bound,
      { kind: "chatgpt", threadId: "original-conversation", hostId: null }, false);
    expect(preview(f, task.projectId).items.find(item => item.ref.taskId === bound.id)?.reasons).toContain("active-continuation");
    f.registry.continuationStore().unbind(bound.id, 1);
    expect(archive(f, [bound]).appliedTaskIds).toEqual([bound.id]);
  });

  it("keeps the inferred activity bucket reusable without archiving or linking it", async () => {
    const f = await fixture();
    const input = { principalId: principal, toolName: "files.read", title: "Small check", category: "files",
      startedAt: new Date().toISOString(), projectRoot: f.workspace };
    const task = f.registry.attachActivity(input);
    f.registry.updateTask({ taskId: task.id, agentId: principal, status: "cancelled" }, principal);
    const target = create(f, "goal");
    const result = preview(f, task.projectId);
    expect(result.items.find(item => item.ref.taskId === task.id)?.reasons).toContain("inferred-activity");
    expect(() => archive(f, [task])).toThrowError(expect.objectContaining({ code: "POLICY_DENIED" }));
    expect(f.registry.organizeTasks({ mode: "preview", operation: "link", projectId: task.projectId,
      taskIds: [task.id], targetTaskId: target.id }).items[0]?.reasons).toContain("inferred-activity");
    expect(f.registry.attachActivity(input).id).toBe(task.id);
    expect(f.registry.requiredTask(task.id)).toMatchObject({ status: "running", archivedAt: null });
  });

  it("links only the selected duplicate and keeps both immutable histories accessible by their original identities", async () => {
    const f = await fixture(), source = create(f, "Duplicate"), target = create(f, "Canonical goal");
    const histories = [f.registry.detail(source.id), f.registry.detail(target.id)];
    archive(f, [source]);
    const result = f.registry.organizeTasks({ mode: "preview", operation: "link", projectId: source.projectId,
      taskIds: [source.id], targetTaskId: target.id });
    expect(result.items.map(item => item.ref.taskId)).toEqual([source.id, target.id]);
    expect(result.eligibleTaskIds).toEqual([source.id]);
    const applied = f.registry.organizeTasks({ mode: "apply", operation: "link", projectId: source.projectId,
      tasks: [result.items[0]!.ref], target: result.items[1]!.ref });
    expect(applied.appliedTaskIds).toEqual([source.id]);
    expect(f.registry.requiredTask(source.id)).toMatchObject({ status: "succeeded", mergedIntoTaskId: target.id, archivedAt: expect.any(String) });
    expect(f.registry.detail(target.id)).toEqual(histories[1]);
    expect(f.registry.detail(source.id).messages).toEqual(histories[0]!.messages);
    const other = create(f, "Other");
    const invalid = f.registry.organizeTasks({ mode: "preview", operation: "link", projectId: source.projectId,
      taskIds: [other.id], targetTaskId: source.id });
    expect(invalid.items[0]?.reasons).toContain("target-is-linked");
    f.registry.organizeTasks({ mode: "apply", operation: "restore", projectId: source.projectId, tasks: [ref(f, source.id)] });
    expect(f.registry.requiredTask(source.id)).toMatchObject({ mergedIntoTaskId: null, archivedAt: null });
  });

  it("requires an explicit same-project/principal target and CAS-checks both sides", async () => {
    const f = await fixture(), a = create(f, "source"), b = create(f, "target");
    const p = f.registry.organizeTasks({ mode: "preview", operation: "link", projectId: a.projectId, taskIds: [a.id], targetTaskId: b.id });
    vi.setSystemTime(now + 10); f.registry.addUserMessage(b.id, "Target changed");
    expect(() => f.registry.organizeTasks({ mode: "apply", operation: "link", projectId: a.projectId,
      tasks: [p.items[0]!.ref], target: p.items[1]!.ref })).toThrowError(expect.objectContaining({ code: "STALE_HASH" }));
    expect(f.registry.requiredTask(a.id).archivedAt).toBeNull();
    expect(() => f.registry.organizeTasks({ mode: "preview", operation: "link", projectId: a.projectId,
      taskIds: [a.id], targetTaskId: a.id })).toThrowError(expect.objectContaining({ code: "INVALID_INPUT" }));
    const otherPrincipal = f.registry.createTask({ title: "Other principal", status: "succeeded" }, "other", f.workspace);
    expect(f.registry.organizeTasks({ mode: "preview", operation: "link", projectId: a.projectId,
      taskIds: [a.id], targetTaskId: otherPrincipal.id }).items[0]?.reasons).toContain("different-principal");
    const root = join(f.workspace, "other-project"); await mkdir(root);
    const otherProject = create(f, "Other project", { projectRoot: root });
    expect(f.registry.organizeTasks({ mode: "preview", operation: "link", projectId: a.projectId,
      taskIds: [a.id], targetTaskId: otherProject.id }).items[0]?.reasons).toContain("different-project");
  });
});
