import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { taskExecutionElapsedMs } from "@sovereign/control-plane-contract";
import { TaskRegistry } from "../src/task-registry.js";

const roots: string[] = [], registries: TaskRegistry[] = [];
const BASE = Date.parse("2026-11-30T08:00:00.000Z"), PRINCIPAL = "execution-owner";
const at = (milliseconds: number) => { vi.setSystemTime(BASE + milliseconds); return new Date().toISOString(); };
afterEach(async () => {
  for (const registry of registries.splice(0)) registry.close();
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 })));
});
function open(path: string): TaskRegistry { const registry = new TaskRegistry({ databasePath: path }); registries.push(registry); return registry; }
async function fixture() {
  vi.useFakeTimers(); at(0);
  const root = await mkdtemp(join(tmpdir(), "scr-task-executions-")); roots.push(root);
  const workspace = join(root, "workspace"); await mkdir(workspace);
  const path = join(root, "tasks.sqlite"), registry = open(path);
  const task = registry.createTask({ title: "Real work", status: "running", agentId: "owner", agentName: "Owner" }, PRINCIPAL, workspace, "agent", "session-a");
  const start = (id: string, milliseconds: number, sessionId = "session-a", toolName = "files.read") =>
    registry.attachActivity({ activityId: id, principalId: PRINCIPAL, sessionId, toolName, title: "Read source", category: "filesystem", startedAt: at(milliseconds), projectRoot: workspace });
  const finish = (id: string, milliseconds: number, remaining = 0) =>
    registry.completeActivity(task.id, "succeeded", at(milliseconds), remaining, "Source read", "session-a", { activityId: id, toolName: "files.read", outcome: "succeeded" });
  return { path, workspace, registry, task, start, finish, execution: () => registry.requiredTask(task.id).execution! };
}

describe("actual Task execution rounds", () => {
  it("does not turn claim, heartbeat or polling into work; detail, list and active counts agree", async () => {
    const f = await fixture();
    f.registry.claimTask({ taskId: f.task.id, agentId: "owner", agentName: "Owner", expectedCurrentAgentId: "owner" }, PRINCIPAL, "session-a");
    f.registry.heartbeat({ taskId: f.task.id, agentId: "owner", status: "running" }, PRINCIPAL, "session-a");
    f.start("poll", 1000, "session-a", "system.info");
    expect(f.execution()).toBeNull();
    expect(f.registry.snapshot().projects[0]!.activeTaskCount).toBe(0);
    const observed = f.start("read", 2000).execution!;
    expect(observed).toMatchObject({ source: "observed-tools", nativeTurnId: null, state: "running", startedAt: at(2000) });
    const page = f.registry.snapshot().projects[0]!;
    expect(page.tasks[0]!.execution).toEqual(f.execution());
    expect(page.activeTaskCount).toBe(1);
    expect(f.registry.requiredTask(f.task.id).status).toBe("running");
  });

  it("expires work separately from a healthy heartbeat and starts a new observed round after an unknown gap", async () => {
    const f = await fixture(), first = f.start("a", 0).execution!;
    f.finish("a", 1000);
    at(299000); f.registry.heartbeat({ taskId: f.task.id, agentId: "owner" }, PRINCIPAL, "session-a");
    at(302000);
    expect(f.execution()).toMatchObject({ id: first.id, state: "offline", reason: "observation-expired", elapsedMs: 301000 });
    expect(f.registry.snapshot().projects[0]!.activeTaskCount).toBe(0);
    expect(f.registry.requiredTask(f.task.id).agent.presence).toBe("online");
    const next = f.start("b", 303000).execution!;
    expect(next.id).not.toBe(first.id);
    expect(next.elapsedMs).toBe(0);
    expect(next.startedAt).toBe(new Date(BASE + 303000).toISOString());
  });

  it("keeps a real long tool live while its transport is observed, then stops idle heartbeats extending it", async () => {
    const f = await fixture(), first = f.start("long-tool", 0).execution!;
    for (let minute = 1; minute <= 7; minute += 1) {
      const observedAt = at(minute * 60_000);
      f.registry.touchSessionActivity(PRINCIPAL, "session-a", observedAt);
      f.registry.sweepExpiredSessionLeases(observedAt);
      expect(f.execution()).toMatchObject({ id: first.id, state: "running" });
    }
    f.finish("long-tool", 420000);
    expect(taskExecutionElapsedMs(f.execution())).toBe(420000);
    for (let minute = 8; minute <= 13; minute += 1) f.registry.touchSessionActivity(PRINCIPAL, "session-a", at(minute * 60_000));
    expect(f.execution()).toMatchObject({ id: first.id, state: "offline", reason: "observation-expired", elapsedMs: 720000 });
  });

  it("freezes a pause, ignores running heartbeats, and resumes the same observed round only on real work", async () => {
    const f = await fixture(), first = f.start("a", 0).execution!;
    f.finish("a", 1000);
    at(10000); f.registry.heartbeat({ taskId: f.task.id, agentId: "owner", status: "waiting-user" }, PRINCIPAL, "session-a");
    expect(f.execution()).toMatchObject({ state: "paused", elapsedMs: 10000, runningSince: null });
    at(60000); f.registry.heartbeat({ taskId: f.task.id, agentId: "owner", status: "running" }, PRINCIPAL, "session-a");
    expect(f.execution()).toMatchObject({ id: first.id, state: "paused", elapsedMs: 10000 });
    f.start("b", 90000);
    at(100000);
    expect(f.execution()).toMatchObject({ id: first.id, state: "running" });
    expect(taskExecutionElapsedMs(f.execution())).toBe(20000);
  });

  it("counts overlapping tools once and rejects a late completion after the session closes", async () => {
    const f = await fixture();
    f.start("a", 0); f.start("b", 10000); f.finish("a", 60000, 1); f.finish("b", 90000);
    expect(taskExecutionElapsedMs(f.execution())).toBe(90000);
    f.start("c", 95000);
    f.registry.closeSession(PRINCIPAL, "session-a", "Transport disconnected", at(100000));
    f.finish("c", 150000);
    expect(f.execution()).toMatchObject({ state: "offline", reason: "session-closed", elapsedMs: 100000 });
    at(160000); f.registry.heartbeat({ taskId: f.task.id, agentId: "owner" }, PRINCIPAL, "session-b");
    expect(f.execution()!.state).toBe("offline");
    const previousId = f.execution().id;
    expect(f.start("d", 170000, "session-b").execution!.id).not.toBe(previousId);
  });

  it("finishes the old owner's round without converting a claim to work", async () => {
    const f = await fixture(), first = f.start("a", 0).execution!;
    f.finish("a", 1000);
    at(60000);
    const claimed = f.registry.claimTask({ taskId: f.task.id, expectedCurrentAgentId: "owner", agentId: "next", agentName: "Next" }, PRINCIPAL, "session-b");
    expect(claimed.execution).toMatchObject({ id: first.id, state: "finished", reason: "owner-changed", elapsedMs: 60000 });
    expect(f.registry.snapshot().projects[0]!.activeTaskCount).toBe(0);
    expect(f.start("b", 61000, "session-b").execution).toMatchObject({ agentId: "next", state: "running", source: "observed-tools" });
  });

  it("retains elapsed time over a clean restart and never counts downtime", async () => {
    const f = await fixture(); f.start("a", 0); f.finish("a", 1000);
    at(20000); f.registry.close();
    at(3600000);
    const restarted = open(f.path);
    expect(restarted.requiredTask(f.task.id).execution).toMatchObject({ state: "offline", reason: "runtime-stopped", elapsedMs: 20000 });
    expect(restarted.requiredTask(f.task.id).status).toBe("running");
  });

  it("recovers an unclean restart only through the last actual observation", async () => {
    const f = await fixture(); f.start("a", 0); f.finish("a", 10000);
    // A second isolated registry models recovery from a process that never emitted a clean close.
    at(3600000); const recovered = open(f.path);
    expect(recovered.requiredTask(f.task.id).execution).toMatchObject({ state: "offline", reason: "runtime-restarted", elapsedMs: 10000 });
    const database = new DatabaseSync(f.path);
    try { expect((database.prepare("SELECT COUNT(*) AS n FROM task_execution_rounds_v1").get() as { n: number }).n).toBe(1); }
    finally { database.close(); }
  });

  it("uses only an explicit native turn identity for native timing and keeps pause/resume/new-turn boundaries", async () => {
    const f = await fixture();
    const native = (phase: "started" | "paused" | "resumed" | "completed", milliseconds: number, turnId = "native-1") => {
      const observedAt = at(milliseconds);
      f.registry.observeNativeTaskTurn({ taskId: f.task.id, turnId, phase, observedAt, ...(phase === "started" ? { startedAt: observedAt } : {}) }, PRINCIPAL, "session-a");
    };
    native("started", 0);
    const first = f.execution();
    expect(first).toMatchObject({ source: "native-turn", nativeTurnId: "native-1" });
    native("paused", 10000); f.start("a", 20000);
    expect(f.execution()).toMatchObject({ id: first.id, state: "paused", elapsedMs: 10000 });
    native("resumed", 30000); native("completed", 50000);
    expect(f.execution()).toMatchObject({ id: first.id, state: "finished", elapsedMs: 30000 });
    native("started", 60000); // duplicate provider event cannot reset a completed turn
    expect(f.execution().id).toBe(first.id);
    native("started", 70000, "native-2");
    expect(f.execution().id).not.toBe(first.id);
    expect(f.execution()).toMatchObject({ source: "native-turn", nativeTurnId: "native-2", elapsedMs: 0 });
  });
});
