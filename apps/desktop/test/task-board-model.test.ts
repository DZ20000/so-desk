import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopTaskExecution, DesktopTaskListItem } from "../src/shared.js";
import { compareTaskBoardTasks, taskBusinessUpdatedAt, taskBoardCounts, taskBoardLane, taskBoardState,
  taskBoardStateDetail, taskCoordinationPendingLabel, taskHasCurrentAgentSession, taskHasLiveAgent } from "../src/renderer/task-board-model.js";

const NOW = Date.parse("2026-11-30T08:01:00.000Z");
function execution(patch: Partial<DesktopTaskExecution> = {}): DesktopTaskExecution {
  return { id: "round-1", agentId: "agent-1", source: "observed-tools", nativeTurnId: null, state: "running", reason: null,
    startedAt: new Date(NOW - 60_000).toISOString(), elapsedMs: 0, runningSince: new Date(NOW - 60_000).toISOString(),
    runningUntil: new Date(NOW + 240_000).toISOString(), lastObservedAt: new Date(NOW).toISOString(), endedAt: null, ...patch };
}
function task(patch: Partial<DesktopTaskListItem> = {}): DesktopTaskListItem {
  return { id: "task-1", title: "Task", category: "development", status: "running", source: "agent", summaryPreview: "", currentStep: "",
    progress: { current: null, total: null, label: null }, agent: { id: "agent-1", name: "Agent", presence: "online", lastHeartbeatAt: new Date(NOW).toISOString() },
    execution: null, lastActivityLabel: null, lastActivityAt: new Date(NOW).toISOString(), unreadUserMessageCount: 0,
    coordinationPendingCount: 0, messageCount: 0, updatedAt: new Date(NOW).toISOString(), ...patch };
}
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

describe("Task business state and real execution", () => {
  it("keeps a recently online old conversation available without inventing a running round", () => {
    const value = task();
    expect(taskHasCurrentAgentSession(value)).toBe(true);
    expect(taskHasLiveAgent(value)).toBe(false);
    expect(taskBoardLane(value)).toBe("unfinished");
    expect(taskBoardState(value)).toBe("resumable");
    expect(taskBoardStateDetail(value)).toContain("No current execution round");
    expect(value.status).toBe("running");
  });

  it("shows confirmed work independently of delayed heartbeat presentation", () => {
    const value = task({ execution: execution(), agent: { ...task().agent, presence: "stale" } });
    expect(taskHasLiveAgent(value)).toBe(true);
    expect(taskBoardLane(value)).toBe("current");
    expect(taskBoardState(value)).toBe("running");
    expect(value.agent.presence).toBe("stale");
  });

  it("freezes stale execution at the work deadline even when the connection stays online", () => {
    const value = task({ execution: execution() }), before = JSON.stringify(value);
    expect(taskBoardLane(value, NOW + 239_999)).toBe("current");
    expect(taskBoardLane(value, NOW + 240_000)).toBe("unfinished");
    expect(taskBoardState(value, NOW + 240_000)).toBe("execution-unconfirmed");
    expect(JSON.stringify(value)).toBe(before);
  });

  it.each(["online", "stale", "offline", "unknown"] as const)("does not turn %s presence into execution or complete business work", presence => {
    for (const status of ["queued", "planning", "running"] as const) {
      const value = task({ status, agent: { ...task().agent, presence } });
      expect(taskBoardState(value)).toBe("resumable");
      expect(taskBoardLane(value)).toBe("unfinished");
      expect(value.status).toBe(status);
    }
  });

  it("keeps a paused round distinct from an available conversation", () => {
    const value = task({ execution: execution({ state: "paused", reason: "task-paused", elapsedMs: 40_000, runningSince: null, runningUntil: null }) });
    expect(taskBoardState(value)).toBe("execution-paused");
    expect(taskBoardLane(value)).toBe("unfinished");
    expect(taskBoardStateDetail(value)).toContain("Elapsed work time is retained");
  });

  it("keeps actual user action, terminal follow-ups and automatic activity distinct", () => {
    for (const status of ["waiting-user", "blocked", "failed"] as const) expect(taskBoardLane(task({ status }))).toBe("attention");
    const pending = task({ status: "waiting-user", unreadUserMessageCount: 1 });
    expect(taskBoardLane(pending)).toBe("unfinished");
    for (const status of ["succeeded", "cancelled"] as const) {
      const followUp = task({ status, unreadUserMessageCount: 1 });
      expect(taskBoardLane(followUp)).toBe("history");
      expect(taskBoardState(followUp)).toBe("follow-up-pending");
    }
    expect(taskBoardState(task({ source: "inferred" }))).toBe("observed-activity");
    expect(taskBoardLane(task({ source: "inferred" }))).toBe("activity");
  });

  it("counts only a proven round as current while retaining every old conversation", () => {
    const values = [task({ id: "work", execution: execution() }), task({ id: "old-online" }), task({ id: "old-offline", agent: { ...task().agent, presence: "offline" } }),
      task({ id: "blocked", status: "blocked" }), task({ id: "done", status: "succeeded" }), task({ id: "automatic", source: "inferred" })];
    expect(taskBoardCounts(values)).toEqual({ current: 1, unfinished: 2, attention: 1, history: 1, activity: 1, all: 6 });
  });

  it("keeps coordination counters and recency sorting separate from execution state", () => {
    const old = task({ id: "old", coordinationPendingCount: 2, lastActivityAt: "2026-11-29T08:00:00.000Z" });
    const recent = task({ id: "recent" }), polled = { ...old, updatedAt: "2026-12-01T08:00:00.000Z" };
    expect(taskCoordinationPendingLabel(old)).toBe("2 coordination pending");
    expect(taskBusinessUpdatedAt(polled)).toBe(old.lastActivityAt);
    expect([polled, recent].sort(compareTaskBoardTasks).map(value => value.id)).toEqual(["recent", "old"]);
    expect(taskBoardLane(old)).toBe("unfinished");
    expect([task({ id: "b", lastActivityAt: null }), task({ id: "a", lastActivityAt: "invalid" })].sort(compareTaskBoardTasks).map(value => value.id)).toEqual(["a", "b"]);
  });
});
