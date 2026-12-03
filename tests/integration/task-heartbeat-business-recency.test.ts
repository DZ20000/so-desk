import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";

import type { DesktopTaskHeartbeatInput } from "../../packages/control-plane-contract/src/tasks.js";
import { compareTaskBoardTasks } from "../../apps/desktop/src/renderer/task-board-model.js";
import { TASK_SESSION_LEASE_TTL_MS } from "../../packages/control-plane/src/task-session-leases.js";
import { fixture } from "./task-registry-fixture.js";

const START = Date.parse("2026-09-01T10:00:00.000Z");
const PRINCIPAL = "heartbeat-order-principal";

interface StoredTimes {
  readonly project_updated_at: string;
  readonly last_seen_at_unix_ms: number;
  readonly expires_at_unix_ms: number;
  readonly closed_at_unix_ms: number | null;
}

function storedTimes(databasePath: string, taskId: string): StoredTimes {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = database.prepare(`
      SELECT p.updated_at AS project_updated_at,
        l.last_seen_at_unix_ms, l.expires_at_unix_ms, l.closed_at_unix_ms
      FROM tasks t
      JOIN task_projects p ON p.id = t.project_id
      JOIN task_agent_session_leases_v1 l ON l.task_id = t.id
      WHERE t.id = ?
    `).get(taskId) as StoredTimes | undefined;
    expect(row).toBeDefined();
    return row!;
  } finally {
    database.close();
  }
}

async function twoTasks(status: "running" | "planning" = "running") {
  const value = await fixture();
  const roots = [join(value.workspace, "project-a"), join(value.workspace, "project-b")];
  await Promise.all(roots.map((root) => mkdir(root)));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  const create = (title: string, projectRoot: string, agentId: string) =>
    value.registry.createTask({
      title, projectRoot, status, currentStep: "Step 1",
      progressCurrent: 1, progressTotal: 10, progressLabel: "One complete",
      agentId, agentName: "Fixture Agent",
    }, PRINCIPAL, value.workspace, "agent", `session-${agentId}`);
  const a = create("Task A", roots[0]!, "agent-a");
  vi.setSystemTime(START + 1_000);
  const b = create("Task B", roots[1]!, "agent-b");
  const snapshot = () => value.registry.snapshot();
  const order = () => snapshot().projects.flatMap((project) => project.tasks)
    .sort(compareTaskBoardTasks).map((task) => task.id);
  const projects = () => snapshot().projects.map((project) => project.id);
  const heartbeat = (taskId: string, agentId: string, patch: Partial<DesktopTaskHeartbeatInput> = {}) =>
    value.registry.heartbeat({ ...patch, taskId, agentId }, PRINCIPAL, `session-${agentId}`);
  return { ...value, a, b, snapshot, order, projects, heartbeat };
}

describe("task heartbeat business recency", () => {
  it("renews real leases without alternating task or project order on ordinary heartbeats", async () => {
    const f = await twoTasks();
    const initial = new Map([f.a, f.b].map((task) => [task.id, task]));
    const projectTimes = new Map([f.a, f.b].map((task) => [
      task.id, storedTimes(f.databasePath, task.id).project_updated_at,
    ]));
    expect(f.order()).toEqual([f.b.id, f.a.id]);
    expect(f.projects()).toEqual([f.b.projectId, f.a.projectId]);
    const revision = f.snapshot().revision;
    const changes = f.changes.length;

    for (const [index, task] of [f.a, f.b, f.a].entries()) {
      const now = START + (index + 2) * 1_000;
      vi.setSystemTime(now);
      const result = f.heartbeat(task.id, task.agent.id!);
      const stored = storedTimes(f.databasePath, task.id);
      const before = initial.get(task.id)!;
      expect(result.task.lastActivityAt).toBe(before.lastActivityAt);
      expect(result.task.agent.presence).toBe("online");
      expect(result.task.agent.lastHeartbeatAt).toBe(new Date(now).toISOString());
      expect(stored.last_seen_at_unix_ms).toBe(now);
      expect(stored.expires_at_unix_ms).toBe(now + TASK_SESSION_LEASE_TTL_MS);
      expect(stored.closed_at_unix_ms).toBeNull();
      expect.soft({
        ...result.task,
        agent: { ...result.task.agent, lastHeartbeatAt: before.agent.lastHeartbeatAt },
      }).toEqual(before);
      expect.soft(stored.project_updated_at).toBe(projectTimes.get(task.id));
      expect.soft(f.order()).toEqual([f.b.id, f.a.id]);
      expect.soft(f.projects()).toEqual([f.b.projectId, f.a.projectId]);
    }
    expect(f.snapshot().revision).toBeGreaterThan(revision);
    expect(f.changes.length).toBeGreaterThan(changes);
  });

  it("treats repeated identical business fields and Agent name as lease renewal", async () => {
    const f = await twoTasks();
    const before = storedTimes(f.databasePath, f.a.id);
    vi.setSystemTime(START + 2_000);
    const result = f.heartbeat(f.a.id, "agent-a", {
      agentName: f.a.agent.name!,
      status: "running",
      currentStep: f.a.currentStep,
      progressCurrent: f.a.progress.current,
      progressTotal: f.a.progress.total,
      progressLabel: f.a.progress.label,
      acknowledgeThroughSequence: 0,
    });
    expect(result.task.agent.lastHeartbeatAt).toBe(new Date(START + 2_000).toISOString());
    expect.soft(result.task.updatedAt).toBe(f.a.updatedAt);
    expect.soft(storedTimes(f.databasePath, f.a.id).project_updated_at).toBe(before.project_updated_at);
    expect.soft(f.order()).toEqual([f.b.id, f.a.id]);
    expect.soft(f.projects()).toEqual([f.b.projectId, f.a.projectId]);
  });

  it.each([
    ["current step", { currentStep: "Step 2" }],
    ["progress current", { progressCurrent: 2 }],
    ["progress total", { progressTotal: 20 }],
    ["progress label", { progressLabel: "Two complete" }],
  ] as const)("preserves observable recency for a real change to %s", async (_label, patch) => {
    const f = await twoTasks();
    vi.setSystemTime(START + 2_000);
    const result = f.heartbeat(f.a.id, "agent-a", patch);
    const expectedTime = new Date(START + 2_000).toISOString();
    expect(result.task.updatedAt).toBe(expectedTime);
    expect(storedTimes(f.databasePath, f.a.id).project_updated_at).toBe(expectedTime);
    expect(result.task.currentStep).toBe("currentStep" in patch ? patch.currentStep : f.a.currentStep);
    expect(result.task.progress).toEqual({
      current: "progressCurrent" in patch ? patch.progressCurrent : f.a.progress.current,
      total: "progressTotal" in patch ? patch.progressTotal : f.a.progress.total,
      label: "progressLabel" in patch ? patch.progressLabel : f.a.progress.label,
    });
    expect(result.task.lastActivityAt).toBe(expectedTime);
    expect(f.order()).toEqual([f.a.id, f.b.id]);
    expect(f.projects()).toEqual([f.a.projectId, f.b.projectId]);
  });

  it("keeps a real workflow transition observable and correctly prioritized", async () => {
    const f = await twoTasks("planning");
    vi.setSystemTime(START + 2_000);
    const result = f.heartbeat(f.a.id, "agent-a", { status: "running" });
    expect(result.task.status).toBe("running");
    expect(result.task.updatedAt).toBe(new Date(START + 2_000).toISOString());
    expect(f.order()).toEqual([f.a.id, f.b.id]);
    expect(f.projects()).toEqual([f.a.projectId, f.b.projectId]);
  });

  it("records a new ACK without changing business recency or outweighing newer work", async () => {
    const f = await twoTasks();
    vi.setSystemTime(START + 2_000);
    f.registry.addUserMessage(f.a.id, "First request");
    const latest = f.registry.addUserMessage(f.a.id, "Second request").messages.at(-1)!;
    vi.setSystemTime(START + 2_500);
    f.registry.addUserMessage(f.b.id, "Other pending request");
    expect(f.order()).toEqual([f.b.id, f.a.id]);
    vi.setSystemTime(START + 3_000);
    const result = f.heartbeat(f.a.id, "agent-a", { acknowledgeThroughSequence: latest.sequence });
    const expectedTime = new Date(START + 3_000).toISOString();
    const businessTime = new Date(START + 2_000).toISOString();
    expect(result.task.updatedAt).toBe(businessTime);
    expect(result.task.lastActivityAt).toBe(businessTime);
    expect(result.task.lastActivityLabel).toBe("User message saved");
    expect(storedTimes(f.databasePath, f.a.id).project_updated_at).toBe(businessTime);
    expect(result.task.unreadUserMessageCount).toBe(0);
    expect(result.pendingUserMessages).toEqual([]);
    expect(f.registry.detail(f.a.id).messages.filter((message) => message.role === "user")
      .map((message) => message.acknowledgedAt)).toEqual([expectedTime, expectedTime]);
    expect(f.order()).toEqual([f.b.id, f.a.id]);
    expect(f.projects()).toEqual([f.b.projectId, f.a.projectId]);
  });

  it("does not advance business recency for the same or already-clamped ACK", async () => {
    const f = await twoTasks();
    const message = f.registry.addUserMessage(f.a.id, "Acknowledge once").messages.at(-1)!;
    vi.setSystemTime(START + 2_000);
    const acknowledged = f.heartbeat(f.a.id, "agent-a", { acknowledgeThroughSequence: message.sequence });
    const before = storedTimes(f.databasePath, f.a.id);
    for (const [index, watermark] of [message.sequence, message.sequence + 100].entries()) {
      vi.setSystemTime(START + (index + 3) * 1_000);
      const repeated = f.heartbeat(f.a.id, "agent-a", { acknowledgeThroughSequence: watermark });
      expect(repeated.task.agent.lastHeartbeatAt).toBe(new Date(START + (index + 3) * 1_000).toISOString());
      expect(repeated.pendingUserMessages).toEqual([]);
      expect.soft(repeated.task.updatedAt).toBe(acknowledged.task.updatedAt);
      expect.soft(storedTimes(f.databasePath, f.a.id).project_updated_at).toBe(before.project_updated_at);
      expect(f.registry.detail(f.a.id).messages.find((entry) => entry.id === message.id)?.acknowledgedAt)
        .toBe(new Date(START + 2_000).toISOString());
    }
  });

  it("rejects a different Agent name without changing business state or its lease", async () => {
    const f = await twoTasks();
    const before = f.registry.requiredTask(f.a.id);
    const times = storedTimes(f.databasePath, f.a.id);
    const revision = f.snapshot().revision;
    const changes = f.changes.length;
    vi.setSystemTime(START + 2_000);
    expect(() => f.heartbeat(f.a.id, "agent-a", { agentName: "Other Agent" }))
      .toThrowError(expect.objectContaining({ code: "POLICY_DENIED" }));
    expect(f.registry.requiredTask(f.a.id)).toEqual(before);
    expect(storedTimes(f.databasePath, f.a.id)).toEqual(times);
    expect(f.snapshot().revision).toBe(revision);
    expect(f.changes.length).toBe(changes);
    expect(f.order()).toEqual([f.b.id, f.a.id]);
    expect(f.projects()).toEqual([f.b.projectId, f.a.projectId]);
  });
});
