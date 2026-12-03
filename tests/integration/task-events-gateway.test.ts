import { afterEach, expect, it, vi } from "vitest";
import type { SendTaskCoordinationMessageResult, TaskCoordinationOutbox, TaskEventsWaitResult } from "../../packages/control-plane-contract/src/index.js";
import { createCoordinationMcpFixture, primary, type CoordinationMcpFixture } from "./fixtures/task-coordination-mcp.js";

const fixtures: CoordinationMcpFixture[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const fixture of fixtures.splice(0)) await fixture.close();
});
async function fixture() { const value = await createCoordinationMcpFixture(); fixtures.push(value); return value; }
async function entered<T>(f: CoordinationMcpFixture, start: () => Promise<T>) {
  const original = f.registry.waitForEvents.bind(f.registry);
  let signal!: () => void;
  const ready = new Promise<void>(resolve => { signal = resolve; });
  const spy = vi.spyOn(f.registry, "waitForEvents").mockImplementation((...args) => {
    const result = original(...args); signal(); return result;
  });
  const pending = start();
  await ready;
  spy.mockRestore();
  return { pending };
}

it("delivers bounded Task event snapshots and committed changes through real HTTP MCP", async () => {
  const f = await fixture(); const a = await f.agent("events-a");
  const initial = primary(await a.call<TaskEventsWaitResult>("tasks.events.wait", { taskId: a.task.id }));
  expect(initial.reason).toBe("snapshot");
  f.registry.addUserMessage(a.task.id, "An existing operator message, never an advisory message.");
  const changed = primary(await a.call<TaskEventsWaitResult>("tasks.events.wait", { taskId: a.task.id, afterCursor: initial.cursor }));
  expect(changed).toMatchObject({ reason: "changed", changed: ["messages"] });
  expect(JSON.stringify(changed)).not.toContain("An existing operator message");
  const { pending } = await entered(f, () => a.call<TaskEventsWaitResult>("tasks.events.wait", { taskId: a.task.id, afterCursor: changed.cursor }));
  expect(f.registry.eventWaiterCount).toBe(1);
  f.registry.updateTask({ taskId: a.task.id, agentId: a.agentId, status: "blocked", progressCurrent: 1, progressTotal: 3 }, "chatgpt-web", a.transportId);
  expect(primary(await pending)).toMatchObject({ reason: "changed", changed: ["status", "progress"], snapshot: { status: "blocked", progress: { current: 1, total: 3 } } });
  expect(f.registry.eventWaiterCount).toBe(0);
});

it("does not create a Task binding or wake from the waiting tool's own lifecycle", async () => {
  const f = await fixture(); const a = await f.agent("read-only-events"); const unbound = await f.transport();
  const input = { taskId: a.task.id, conditions: ["activity"] };
  const initial = primary(await f.call<TaskEventsWaitResult>(unbound, "tasks.events.wait", input));
  const before = f.registry.requiredTask(a.task.id);
  const result = primary(await f.call<TaskEventsWaitResult>(unbound, "tasks.events.wait", { ...input, afterCursor: initial.cursor, timeoutMs: 30 }));
  expect(result).toMatchObject({ reason: "timeout", changed: [] });
  expect(f.registry.requiredTask(a.task.id)).toEqual(before);
  expect(f.registry.eventWaiterCount).toBe(0);
});

it("ignores pure heartbeat renewal and rejects another principal's Task", async () => {
  const f = await fixture(); const a = await f.agent("events-owner");
  const initial = primary(await a.call<TaskEventsWaitResult>("tasks.events.wait", { taskId: a.task.id }));
  const { pending } = await entered(f, () => a.call<TaskEventsWaitResult>("tasks.events.wait", { taskId: a.task.id, afterCursor: initial.cursor, timeoutMs: 100 }));
  f.registry.heartbeat({ taskId: a.task.id, agentId: a.agentId }, "chatgpt-web", a.transportId);
  expect(f.registry.eventWaiterCount).toBe(1);
  expect(primary(await pending).reason).toBe("timeout");
  const other = f.registry.createTask({ projectRoot: a.task.projectRoot, title: "Another principal", agentId: "private-owner", agentName: "Private owner" }, "another-principal", a.task.projectRoot, "agent", "private-transport");
  const refused = await a.call("tasks.events.wait", { taskId: other.id });
  expect(refused.isError).toBe(true);
  expect(f.registry.eventWaiterCount).toBe(0);
});

it("cancels an actual Task wait when its HTTP MCP session is deleted", async () => {
  const f = await fixture(); const a = await f.agent("events-delete");
  const initial = primary(await a.call<TaskEventsWaitResult>("tasks.events.wait", { taskId: a.task.id }));
  const original = f.registry.waitForEvents.bind(f.registry);
  let enteredWait!: () => void; let settledWait!: () => void;
  const began = new Promise<void>(resolve => { enteredWait = resolve; });
  const settled = new Promise<void>(resolve => { settledWait = resolve; });
  vi.spyOn(f.registry, "waitForEvents").mockImplementation((...args) => {
    const result = original(...args); enteredWait();
    return result.finally(settledWait);
  });
  const pending = a.call("tasks.events.wait", { taskId: a.task.id, afterCursor: initial.cursor, timeoutMs: 60_000 }).catch(error => error);
  await began;
  expect(f.registry.eventWaiterCount).toBe(1);
  await f.deleteTransport(a.transportId);
  await settled;
  expect(f.registry.eventWaiterCount).toBe(0);
  await pending;
}, 20_000);

it("request cancellation preserves a real no-ack queue while the recipient lease remains live", async () => {
  const f = await fixture(); const sender = await f.agent("cancel-sender"); const target = await f.agent("cancel-target");
  const initial = primary(await target.call<TaskEventsWaitResult>("tasks.events.wait", { taskId: target.task.id }));
  const sent = primary(await sender.call<SendTaskCoordinationMessageResult>("tasks.coordination.send", {
    ...sender.source, targetTaskId: target.task.id, content: "Read only in a returned tool result.",
    idempotencyKey: "cancel-no-ack", deliveryMode: "piggyback", requiresAcknowledgement: false,
  }));
  const original = f.registry.waitForEvents.bind(f.registry);
  let enteredWait!: () => void; let settledWait!: () => void;
  const entered = new Promise<void>(resolve => { enteredWait = resolve; });
  const settled = new Promise<void>(resolve => { settledWait = resolve; });
  vi.spyOn(f.registry, "waitForEvents").mockImplementation((...args) => {
    const result = original(...args); enteredWait(); return result.finally(settledWait);
  });
  const request = f.beginCall(target.transportId, "tasks.events.wait", { taskId: target.task.id, afterCursor: initial.cursor, timeoutMs: 60_000 });
  const finished = request.response.then(response => response.arrayBuffer()).catch(() => undefined);
  await entered;
  expect(f.registry.eventWaiterCount).toBe(1);
  await f.cancelRequest(target.transportId, request.id);
  await settled;
  expect(f.registry.eventWaiterCount).toBe(0);
  const unread = primary(await sender.call<TaskCoordinationOutbox>("tasks.coordination.outbox", sender.mailbox));
  expect(unread.messages.find(message => message.id === sent.message.id)?.readAt).toBeNull();
  request.abort(); await finished;
  const delivered = await target.call("system.info"); primary(delivered);
  expect(delivered.structuredContent?.coordinationInbox).toMatchObject({ pendingCount: 0, messages: [expect.objectContaining({ id: sent.message.id, readAt: expect.any(String) })] });
});
