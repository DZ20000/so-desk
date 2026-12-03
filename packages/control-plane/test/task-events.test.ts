import { describe, expect, it } from "vitest";
import { database, fixture, input, context, openRegistry, PRINCIPAL, task } from "../../../tests/integration/task-coordination-piggyback-fixture.js";

describe("Task event waits", () => {
  it("returns bounded metadata initially and preserves Task ownership, messages and leases", async () => {
    const f = await fixture(); const a = task(f, "a"); const db = database(f);
    f.registry.addUserMessage(a.id, "Private message body stays in the existing inbox.");
    const snapshot = () => ["tasks", "task_messages", "task_agent_session_leases_v1"].map(table => db.prepare(`SELECT * FROM ${table}`).all());
    const before = snapshot();
    const result = await f.registry.waitForEvents({ taskId: a.id }, PRINCIPAL);
    expect(result).toMatchObject({ schemaVersion: "scr.task-events/v1", reason: "snapshot", changed: [], taskId: a.id,
      snapshot: { status: "running", lastUserSequence: 2, lastAgentSequence: 0, messageSequence: 2 } });
    expect(JSON.stringify(result)).not.toContain("Private message body");
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(8_192);
    expect(snapshot()).toEqual(before);
    expect(f.registry.eventWaiterCount).toBe(0);
  });

  it("reports a committed message immediately when it changed between calls", async () => {
    const f = await fixture(); const a = task(f, "a");
    const initial = await f.registry.waitForEvents({ taskId: a.id }, PRINCIPAL);
    f.registry.addUserMessage(a.id, "Continue this task.");
    const result = await f.registry.waitForEvents({ taskId: a.id, afterCursor: initial.cursor }, PRINCIPAL);
    expect(result.reason).toBe("changed"); expect(result.changed).toEqual(["messages"]);
    expect(f.registry.eventWaiterCount).toBe(0);
  });

  it.each(["user", "agent", "status", "progress", "steps"] as const)("resolves a blocked wait on %s changes", async kind => {
    const f = await fixture(); const a = task(f, "a");
    const initial = await f.registry.waitForEvents({ taskId: a.id }, PRINCIPAL);
    const waiting = f.registry.waitForEvents({ taskId: a.id, afterCursor: initial.cursor }, PRINCIPAL);
    expect(f.registry.eventWaiterCount).toBe(1);
    if (kind === "user") f.registry.addUserMessage(a.id, "Follow up.");
    if (kind === "agent") f.registry.addAgentMessage(a.id, "Agent report.", "assistant", "a", undefined, PRINCIPAL, "transport-a");
    if (kind === "status") f.registry.updateTask({ taskId: a.id, agentId: "a", status: "blocked" }, PRINCIPAL, "transport-a");
    if (kind === "progress") f.registry.heartbeat({ taskId: a.id, agentId: "a", progressCurrent: 1, progressTotal: 2 }, PRINCIPAL, "transport-a");
    if (kind === "steps") f.registry.updateTask({ taskId: a.id, agentId: "a", steps: [{ id: "step", title: "Verified step", status: "running", updatedAt: new Date().toISOString() }] }, PRINCIPAL, "transport-a");
    const result = await waiting;
    expect(result.reason).toBe("changed");
    expect(result.changed).toContain(kind === "user" || kind === "agent" ? "messages" : kind === "status" ? "status" : "progress");
    expect(f.registry.eventWaiterCount).toBe(0);
  });

  it("ignores another Task, pure renewal and unselected changes, then times out cleanly", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b");
    const initial = await f.registry.waitForEvents({ taskId: a.id, conditions: ["status"] }, PRINCIPAL);
    const waiting = f.registry.waitForEvents({ taskId: a.id, afterCursor: initial.cursor, conditions: ["status"], timeoutMs: 25 }, PRINCIPAL);
    f.registry.heartbeat({ taskId: a.id, agentId: "a" }, PRINCIPAL, "transport-a");
    f.registry.addUserMessage(b.id, "Other Task.");
    f.registry.addUserMessage(a.id, "Unselected message change.");
    expect(f.registry.eventWaiterCount).toBe(1);
    expect(await waiting).toMatchObject({ reason: "timeout", changed: [] });
    expect(f.registry.eventWaiterCount).toBe(0);
  });

  it("does not lose committed A-to-B-to-A progress changes", async () => {
    const f = await fixture(); const a = task(f, "a");
    const initial = await f.registry.waitForEvents({ taskId: a.id }, PRINCIPAL);
    f.registry.updateTask({ taskId: a.id, agentId: "a", currentStep: "intermediate" }, PRINCIPAL);
    f.registry.updateTask({ taskId: a.id, agentId: "a", currentStep: "" }, PRINCIPAL);
    expect((await f.registry.waitForEvents({ taskId: a.id, afterCursor: initial.cursor, timeoutMs: 0 }, PRINCIPAL)).changed).toEqual(["progress"]);
  });

  it("does not notify for a rolled-back status transaction", async () => {
    const f = await fixture(); const a = task(f, "a"); const db = database(f);
    db.exec("CREATE TRIGGER reject_status_message BEFORE INSERT ON task_messages WHEN NEW.role = 'system' BEGIN SELECT RAISE(ABORT, 'fixture status rollback'); END;");
    const initial = await f.registry.waitForEvents({ taskId: a.id }, PRINCIPAL);
    const waiting = f.registry.waitForEvents({ taskId: a.id, afterCursor: initial.cursor, timeoutMs: 25 }, PRINCIPAL);
    expect(() => f.registry.updateTask({ taskId: a.id, agentId: "a", status: "blocked" }, PRINCIPAL)).toThrow(/fixture status rollback/u);
    expect(await waiting).toMatchObject({ reason: "timeout", snapshot: { status: "running" } });
  });

  it("supports optional business activity and coordination conditions without reading messages", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b");
    const initial = await f.registry.waitForEvents({ taskId: b.id, conditions: ["coordination"] }, PRINCIPAL);
    const waiting = f.registry.waitForEvents({ taskId: b.id, afterCursor: initial.cursor, conditions: ["coordination"] }, PRINCIPAL);
    const sent = f.registry.coordinationStore().send(input(a, b), context(f, "transport-a"));
    expect(await waiting).toMatchObject({ reason: "changed", changed: ["coordination"], snapshot: { coordinationPendingCount: 1 } });
    expect(database(f).prepare("SELECT read_at FROM task_coordination_v2_messages WHERE id = ?").get(sent.message.id)).toEqual({ read_at: null });
    const activity = await f.registry.waitForEvents({ taskId: b.id, conditions: ["activity"] }, PRINCIPAL);
    f.registry.addUserMessage(b.id, "Business activity.");
    expect(await f.registry.waitForEvents({ taskId: b.id, conditions: ["activity"], afterCursor: activity.cursor }, PRINCIPAL)).toMatchObject({ changed: ["activity"] });
  });

  it("requires principal read access, binds cursors to Task and conditions and rejects tampering", async () => {
    const f = await fixture(); const a = task(f, "a"); const b = task(f, "b");
    const initial = await f.registry.waitForEvents({ taskId: a.id }, PRINCIPAL);
    await expect(f.registry.waitForEvents({ taskId: a.id }, "another-principal")).rejects.toMatchObject({ code: "TASK_NOT_FOUND" });
    for (const input of [{ taskId: b.id, afterCursor: initial.cursor },
      { taskId: a.id, afterCursor: initial.cursor, conditions: ["status"] as const },
      { taskId: a.id, afterCursor: initial.cursor.replace(/^te1\./u, "te2.") }]) {
      await expect(f.registry.waitForEvents(input, PRINCIPAL)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }
    const parts = initial.cursor.split("."); parts[2] = (parts[2]![0] === "A" ? "B" : "A") + parts[2]!.slice(1);
    await expect(f.registry.waitForEvents({ taskId: a.id, afterCursor: parts.join(".") }, PRINCIPAL)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(f.registry.eventWaiterCount).toBe(0);
  });

  it("cleans cancelled, already-aborted and Registry-close waits", async () => {
    const f = await fixture(); const a = task(f, "a");
    const initial = await f.registry.waitForEvents({ taskId: a.id }, PRINCIPAL);
    const controller = new AbortController();
    const waiting = f.registry.waitForEvents({ taskId: a.id, afterCursor: initial.cursor }, PRINCIPAL, controller.signal);
    const rejected = expect(waiting).rejects.toMatchObject({ code: "TASK_WAIT_CANCELLED" });
    controller.abort(); await rejected; expect(f.registry.eventWaiterCount).toBe(0);
    await expect(f.registry.waitForEvents({ taskId: a.id }, PRINCIPAL, controller.signal)).rejects.toMatchObject({ code: "TASK_WAIT_CANCELLED" });
    const closed = f.registry.waitForEvents({ taskId: a.id, afterCursor: initial.cursor }, PRINCIPAL);
    const closeRejected = expect(closed).rejects.toMatchObject({ code: "TASK_WAIT_CLOSED" });
    f.registry.close(); await closeRejected; expect(f.registry.eventWaiterCount).toBe(0);
  });

  it("bounds pending waiters and releases capacity on cancellation", async () => {
    const f = await fixture(); const a = task(f, "a"); const controller = new AbortController();
    const initial = await f.registry.waitForEvents({ taskId: a.id }, PRINCIPAL);
    const waiting = Array.from({ length: 8 }, () => f.registry.waitForEvents({ taskId: a.id, afterCursor: initial.cursor }, PRINCIPAL, controller.signal));
    const settled = Promise.allSettled(waiting);
    expect(f.registry.eventWaiterCount).toBe(8);
    await expect(f.registry.waitForEvents({ taskId: a.id, afterCursor: initial.cursor }, PRINCIPAL)).rejects.toMatchObject({ code: "POLICY_DENIED" });
    controller.abort(); await settled; expect(f.registry.eventWaiterCount).toBe(0);
  });

  it("returns explicit resync after service restart or unobserved external SQLite writes", async () => {
    const f = await fixture(); const a = task(f, "a");
    const initial = await f.registry.waitForEvents({ taskId: a.id }, PRINCIPAL);
    const db = database(f);
    db.prepare("UPDATE tasks SET current_step = 'external' WHERE id = ?").run(a.id);
    db.prepare("UPDATE tasks SET current_step = '' WHERE id = ?").run(a.id);
    expect(await f.registry.waitForEvents({ taskId: a.id, afterCursor: initial.cursor, timeoutMs: 0 }, PRINCIPAL)).toMatchObject({ reason: "resync" });
    f.registry.close();
    const reopened = openRegistry(f.databasePath);
    expect(await reopened.waitForEvents({ taskId: a.id, afterCursor: initial.cursor }, PRINCIPAL)).toMatchObject({ reason: "resync" });
    expect(reopened.eventWaiterCount).toBe(0);
  });
});
