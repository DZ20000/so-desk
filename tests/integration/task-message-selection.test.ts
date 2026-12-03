import { expect, it } from "vitest";
import type { DesktopTaskMessagePage, TaskParticipantDirectory, TaskParticipantRequest } from "../../packages/control-plane-contract/src/index.js";
import { createCoordinationMcpFixture, primary } from "./fixtures/task-coordination-mcp.js";
import { fixture } from "./task-registry-fixture.js";

it("reads a contributor's latest messages over real MCP without granting access or acknowledging user instructions", async () => {
  const f = await createCoordinationMcpFixture();
  try {
    const owner = await f.agent("selection-owner"), transport = await f.transport();
    const request = primary(await f.call<TaskParticipantRequest>(transport, "tasks.participants.request", {
      taskId: owner.task.id, agentId: "selection-reviewer", agentName: "Selection reviewer",
    }));
    const directory = primary(await owner.call<TaskParticipantDirectory>("tasks.participants.list", { taskId: owner.task.id }));
    primary(await owner.call("tasks.participants.manage", { taskId: owner.task.id, agentId: owner.agentId,
      participantId: request.id, expectedRevision: request.revision, expectedOwnerEpoch: directory.ownerEpoch, action: "approve" }));
    f.registry.addUserMessage(owner.task.id, "Keep this instruction unread until the responsible Agent acknowledges it.");
    for (let n = 1; n <= 3; n++) {
      primary(await f.call(transport, "tasks.message.send", { taskId: owner.task.id, agentId: "selection-reviewer", content: "Review " + n }));
      primary(await owner.call("tasks.message.send", { taskId: owner.task.id, agentId: owner.agentId, content: "Owner update " + n }));
    }
    const selection = { taskId: owner.task.id, authorAgentId: "selection-reviewer", latest: true, limit: 2 };
    const first = primary(await f.call<DesktopTaskMessagePage>(transport, "tasks.messages.list", selection));
    expect(first.messages.map(message => message.content)).toEqual(["Review 2", "Review 3"]);
    expect(first.selection).toEqual({ authorAgentId: "selection-reviewer", latest: true });
    expect(first.nextCursor).not.toBeNull();
    expect(f.registry.requiredTask(owner.task.id).unreadUserMessageCount).toBe(1);
    primary(await f.call(transport, "tasks.message.send", { taskId: owner.task.id, agentId: "selection-reviewer", content: "Review 4" }));
    const older = primary(await f.call<DesktopTaskMessagePage>(transport, "tasks.messages.list", { ...selection, cursor: first.nextCursor }));
    expect(older.messages.map(message => message.content)).toEqual(["Review 1"]);
    expect(older.nextCursor).toBeNull();
    for (const changed of [
      { ...selection, latest: false, cursor: first.nextCursor },
      { ...selection, authorAgentId: owner.agentId, cursor: first.nextCursor },
      { taskId: owner.task.id, cursor: first.nextCursor },
      { ...selection, afterSequence: 0 },
    ]) expect((await f.call(transport, "tasks.messages.list", changed)).isError).toBe(true);
    const foreign = f.registry.createTask({ title: "Unrelated private history", agentId: "foreign", status: "succeeded" }, "another-principal", owner.task.projectRoot);
    expect((await owner.call("tasks.messages.list", { taskId: foreign.id, latest: true, authorAgentId: "foreign" })).isError).toBe(true);
    const empty = primary(await owner.call<DesktopTaskMessagePage>("tasks.messages.list", {
      taskId: owner.task.id, latest: true, authorAgentId: "missing' OR 1=1",
    }));
    expect(empty.messages).toEqual([]);
    const current = primary(await owner.call<TaskParticipantDirectory>("tasks.participants.list", { taskId: owner.task.id }));
    const grant = current.participants.find(value => value.id === request.id)!;
    primary(await owner.call("tasks.participants.manage", { taskId: owner.task.id, agentId: owner.agentId,
      participantId: grant.id, expectedRevision: grant.revision, expectedOwnerEpoch: current.ownerEpoch, action: "revoke" }));
    expect((await f.call(transport, "tasks.messages.list", selection)).isError).toBe(true);
    expect(f.registry.requiredTask(owner.task.id).unreadUserMessageCount).toBe(1);
  } finally { await f.close(); }
}, 30_000);

it("keeps large selected merged pages complete, newest first across pages, and invalidates restored-source cursors", async () => {
  const f = await fixture(), principal = "selected-history-owner";
  const source = f.registry.createTask({ title: "Original review", agentId: "reviewer", status: "succeeded" }, principal, f.workspace);
  const target = f.registry.createTask({ title: "Main discussion", agentId: "main", status: "succeeded" }, principal, f.workspace);
  const expected: string[] = [];
  for (let n = 0; n < 36; n++) {
    const saved = f.registry.addAgentMessage(source.id, ("Review " + String(n).padStart(2, "0") + " ").padEnd(8_000, "文"),
      "assistant", "reviewer", undefined, principal);
    expected.push(saved.messages.at(-1)!.id);
  }
  const preview = f.registry.organizeTasks({ mode: "preview", operation: "merge", projectId: source.projectId, taskIds: [source.id], targetTaskId: target.id });
  f.registry.organizeTasks({ mode: "apply", operation: "merge", projectId: source.projectId, tasks: [preview.items[0]!.ref], target: preview.items[1]!.ref });
  const input = { taskId: target.id, authorAgentId: "reviewer", latest: true, limit: 500 };
  const newest = f.registry.readMessagePage(input);
  expect(newest.messages.at(-1)?.content.startsWith("Review 35 ")).toBe(true);
  expect(newest.nextCursor).not.toBeNull();
  const ids: string[] = [];
  let cursor: string | undefined, pages = 0;
  do {
    const page = f.registry.readMessagePage({ ...input, ...(cursor === undefined ? {} : { cursor }) });
    expect(Buffer.byteLength(JSON.stringify(page, null, 2), "utf8")).toBeLessThanOrEqual(512 * 1024);
    expect(page.messages.every(message => message.taskId === source.id && message.agentId === "reviewer")).toBe(true);
    ids.unshift(...page.messages.map(message => message.id));
    cursor = page.nextCursor ?? undefined;
    expect(++pages).toBeLessThan(10);
  } while (cursor);
  expect(ids).toEqual(expected);
  expect(new Set(ids).size).toBe(36);
  f.registry.organizeTasks({ mode: "apply", operation: "restore", projectId: source.projectId,
    tasks: [{ taskId: source.id, expectedUpdatedAt: f.registry.requiredTask(source.id).updatedAt }] });
  expect(() => f.registry.readMessagePage({ ...input, cursor: newest.nextCursor! })).toThrowError(expect.objectContaining({ code: "STALE_HASH" }));
  expect(f.registry.readMessagePage(input).messages).toEqual([]);
});
