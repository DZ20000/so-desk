import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { DesktopTaskInbox } from "../../packages/control-plane-contract/src/index.js";
import { createTaskGatewaySessionCallbacks } from "../../packages/control-plane/src/task-gateway-integration.js";
import { TASK_SESSION_LEASE_TABLE, TASK_SESSION_LEASE_TTL_MS } from "../../packages/control-plane/src/task-session-leases.js";
import { database, fixture, NOW, PRINCIPAL, task } from "./task-coordination-piggyback-fixture.js";

it("delivers only the bound Task while explicit principal inbox retains all owned Tasks", async () => {
  const f = await fixture();
  const own = task(f, "own", "session-own");
  const other = task(f, "P1", "session-P1");
  f.registry.addUserMessage(own.id, "Continue this Task.");
  f.registry.addUserMessage(other.id, "P1 operator input must stay in P1.");
  const before = f.registry.inboxForPrincipal(PRINCIPAL);
  const db = database(f);
  const leases = db.prepare(`SELECT * FROM ${TASK_SESSION_LEASE_TABLE} ORDER BY task_id, session_id`).all();
  const callbacks = createTaskGatewaySessionCallbacks(f.registry);
  const read = () => callbacks.onTaskOperatorInbox!({
    principalId: PRINCIPAL, sessionId: "session-own", workspaceRoot: f.workspace, messageLimit: 20,
  }) as DesktopTaskInbox | null;
  const delivered = read();
  expect(delivered).toMatchObject({ totalTaskCount: 1, totalPendingUserMessageCount: 1, truncated: false });
  expect(delivered?.entries.map(entry => entry.task.id)).toEqual([own.id]);
  expect(JSON.stringify(delivered)).not.toContain(other.id);
  expect(JSON.stringify(delivered)).not.toContain("P1 operator");
  expect(read()).toEqual(delivered);
  expect(f.registry.inboxForPrincipal(PRINCIPAL)).toEqual(before);
  expect(before.entries.map(entry => entry.task.id)).toEqual(expect.arrayContaining([own.id, other.id]));
  expect(db.prepare(`SELECT * FROM ${TASK_SESSION_LEASE_TABLE} ORDER BY task_id, session_id`).all()).toEqual(leases);
});

it("does not route an unbound or shared multi-Task transport by principal or recency", async () => {
  const f = await fixture();
  const first = task(f, "first", "shared");
  f.registry.addUserMessage(first.id, "First operator input.");
  expect(f.registry.inboxForSession(PRINCIPAL, "unbound", f.workspace)).toBeNull();
  expect(f.registry.inboxForSession("another-principal", "shared", f.workspace)).toBeNull();
  const second = task(f, "second", "shared");
  f.registry.addUserMessage(second.id, "More recent operator input.");
  expect(f.registry.inboxForSession(PRINCIPAL, "shared", f.workspace)).toBeNull();
  expect(f.registry.inboxForPrincipal(PRINCIPAL).totalTaskCount).toBe(2);
});

it.each(["closed", "expired", "future", "changed-agent", "changed-principal", "terminal", "inferred", "unnamed"] as const)(
  "does not deliver through a %s binding or revive its lease",
  async kind => {
    const f = await fixture();
    const own = task(f, "owner", "session-owner", PRINCIPAL, f.workspace, kind === "inferred" ? "inferred" : "agent");
    f.registry.addUserMessage(own.id, "Unread operator input.");
    const db = database(f);
    if (kind === "closed") f.registry.closeSession(PRINCIPAL, "session-owner", "closed");
    if (kind === "expired") vi.setSystemTime(Date.parse(NOW) + TASK_SESSION_LEASE_TTL_MS);
    if (kind === "future") db.prepare(`UPDATE ${TASK_SESSION_LEASE_TABLE} SET last_seen_at_unix_ms = ? WHERE task_id = ?`).run(Date.parse(NOW) + 1000, own.id);
    if (kind === "changed-agent") db.prepare("UPDATE tasks SET agent_id = ? WHERE id = ?").run("new-owner", own.id);
    if (kind === "changed-principal") db.prepare("UPDATE tasks SET principal_id = ? WHERE id = ?").run("new-principal", own.id);
    if (kind === "terminal") db.prepare("UPDATE tasks SET status = 'succeeded' WHERE id = ?").run(own.id);
    if (kind === "unnamed") db.prepare("UPDATE tasks SET agent_name = NULL WHERE id = ?").run(own.id);
    const leases = db.prepare(`SELECT * FROM ${TASK_SESSION_LEASE_TABLE} WHERE task_id = ?`).all(own.id);
    const ack = db.prepare("SELECT agent_ack_sequence FROM tasks WHERE id = ?").get(own.id);
    expect(f.registry.inboxForSession(PRINCIPAL, "session-owner", f.workspace)).toBeNull();
    expect(db.prepare(`SELECT * FROM ${TASK_SESSION_LEASE_TABLE} WHERE task_id = ?`).all(own.id)).toEqual(leases);
    expect(db.prepare("SELECT agent_ack_sequence FROM tasks WHERE id = ?").get(own.id)).toEqual(ack);
  },
);

it("routes the uniquely bound Task across workspaces and refuses an ambiguous transport", async () => {
  const f = await fixture();
  const sibling = join(f.root, "sibling");
  await mkdir(sibling);
  const outside = f.registry.createTask({ title: "Outside", agentId: "outside", agentName: "Outside owner", status: "running" },
    PRINCIPAL, sibling, "agent", "shared");
  f.registry.addUserMessage(outside.id, "Outside operator message.");
  expect(f.registry.inboxForSession(PRINCIPAL, "shared", f.workspace)?.entries.map(entry => entry.task.id)).toEqual([outside.id]);
  expect(f.registry.inboxForPrincipal(PRINCIPAL).entries.map(entry => entry.task.id)).toContain(outside.id);
  const inside = task(f, "inside", "shared");
  f.registry.addUserMessage(inside.id, "Inside operator message.");
  expect(f.registry.inboxForSession(PRINCIPAL, "shared", f.workspace)).toBeNull();
});

it("pages only unread user messages for the selected Task without acknowledging omitted messages", async () => {
  const f = await fixture();
  const own = task(f, "owner", "session-owner");
  const bodies = ["First\n\n消息", "Second\n\n保留完整正文", "Third"];
  for (const body of bodies) f.registry.addUserMessage(own.id, body);
  const first = f.registry.inboxForSession(PRINCIPAL, "session-owner", f.workspace, 2)!;
  expect(first).toMatchObject({ totalTaskCount: 1, totalPendingUserMessageCount: 3, truncated: true });
  expect(first.entries[0]!.pendingUserMessages.map(message => message.content)).toEqual(bodies.slice(0, 2));
  const deliveredThrough = first.entries[0]!.pendingUserMessages.at(-1)!.sequence;
  f.registry.heartbeat({ taskId: own.id, agentId: own.agent.id!, agentName: own.agent.name!, acknowledgeThroughSequence: deliveredThrough },
    PRINCIPAL, "session-owner");
  const remaining = f.registry.inboxForSession(PRINCIPAL, "session-owner", f.workspace)!;
  expect(remaining).toMatchObject({ totalPendingUserMessageCount: 1, truncated: false });
  expect(remaining.entries[0]!.pendingUserMessages.map(message => message.content)).toEqual(["Third"]);
});

it("does not lose the current Task behind the global inbox task limit", async () => {
  const f = await fixture();
  const own = task(f, "first", "session-own");
  f.registry.addUserMessage(own.id, "Still belongs to this transport.");
  for (let index = 0; index < 21; index++) {
    vi.setSystemTime(Date.parse(NOW) + index + 1);
    const another = task(f, "other-" + index);
    f.registry.addUserMessage(another.id, "Other pending input.");
  }
  expect(f.registry.inboxForPrincipal(PRINCIPAL).entries.some(entry => entry.task.id === own.id)).toBe(false);
  const delivered = f.registry.inboxForSession(PRINCIPAL, "session-own", f.workspace)!;
  expect(delivered.entries.map(entry => entry.task.id)).toEqual([own.id]);
  expect(delivered).toMatchObject({ totalTaskCount: 1, totalPendingUserMessageCount: 1, truncated: false });
});

it("keeps oversized operator input pending with a precise current-Task continuation and no ACK", async () => {
  const f = await fixture(), own = task(f, "budget-owner", "budget-session"), other = task(f, "other", "other-session");
  const body = "Original complete message " + "中".repeat(2000);
  f.registry.addUserMessage(own.id, body);
  f.registry.addUserMessage(other.id, "Another Task must never be suggested.");
  const before = f.registry.inboxForPrincipal(PRINCIPAL);
  const original = before.entries.find(entry => entry.task.id === own.id)!.pendingUserMessages[0]!;
  const callbacks = createTaskGatewaySessionCallbacks(f.registry);
  const page = callbacks.onTaskOperatorInbox!({
    principalId: PRINCIPAL, sessionId: "budget-session", workspaceRoot: f.workspace, messageLimit: 20,
    fits: value => (value as DesktopTaskInbox).entries.length === 0,
  }) as DesktopTaskInbox;
  expect(page).toMatchObject({
    entries: [], taskId: own.id, totalTaskCount: 1, totalPendingUserMessageCount: 1, truncated: true,
    nextCall: { tool: "tasks.messages.list", arguments: { taskId: own.id, afterSequence: original.sequence - 1, limit: 1 } },
  });
  expect(JSON.stringify(page)).not.toContain(other.id);
  expect(f.registry.inboxForPrincipal(PRINCIPAL)).toEqual(before);
  expect(f.registry.detailForPrincipal(own.id, PRINCIPAL).messages.find(message => message.sequence === original.sequence)?.content).toBe(body);
  expect(database(f).prepare("SELECT agent_ack_sequence FROM tasks WHERE id = ?").get(own.id)).toEqual({ agent_ack_sequence: 0 });
});

it("removes only whole operator messages and advances continuation past only included messages", async () => {
  const f = await fixture(), own = task(f, "owner", "budget-session");
  for (const body of ["first complete", "second complete", "third complete"]) f.registry.addUserMessage(own.id, body);
  const before = f.registry.inboxForPrincipal(PRINCIPAL);
  const page = f.registry.inboxForSession(PRINCIPAL, "budget-session", f.workspace, 20,
    value => (value as DesktopTaskInbox).entries.flatMap(entry => entry.pendingUserMessages).length <= 1)!;
  expect(page.entries[0]!.pendingUserMessages.map(message => message.content)).toEqual(["first complete"]);
  expect(page.nextCall).toEqual({
    tool: "tasks.messages.list", arguments: { taskId: own.id, afterSequence: page.entries[0]!.pendingUserMessages[0]!.sequence, limit: 1 },
  });
  expect(f.registry.inboxForPrincipal(PRINCIPAL)).toEqual(before);
});
