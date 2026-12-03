import { describe, expect, it } from "vitest";
import type { DesktopTaskListItem } from "../../../src/shared.js";
import { taskActivityKind, taskBusinessUpdatedAt, taskNeedsOperatorAction } from "../../../src/renderer/task-board-model.js";
import { taskGroups, taskNavigation } from "../../../src/renderer/features/tasks/model.js";
import { TASK_BROWSE_RECENCY_MS, TASK_LONG_INACTIVE_MS, taskInBrowseWindow, taskIsLongInactive } from "../../../src/renderer/features/tasks/task-time.js";
import { resolveTaskPlan } from "../../../src/renderer/features/tasks/resolved-plan.js";
import { runningExecution } from "../tasks-domain/fixtures.js";

const NOW = Date.parse("2026-11-24T12:00:00.000Z");
const at = (age: number) => new Date(NOW - age).toISOString();
function task(id: string, patch: Partial<DesktopTaskListItem> = {}): DesktopTaskListItem {
  return { id, title: id, category: "development", status: "running", source: "agent", summaryPreview: "", currentStep: "",
    progress: { current: 1, total: 4, label: null }, agent: { id: "a", name: "Agent A", presence: "offline", lastHeartbeatAt: null },
    lastActivityLabel: null, lastActivityAt: at(1000), unreadUserMessageCount: 0, coordinationPendingCount: 0, messageCount: 0, updatedAt: at(1000), ...patch };
}
function workingTask(id: string, patch: Partial<DesktopTaskListItem> = {}): DesktopTaskListItem {
  const value = task(id, patch);
  return { ...value, execution: runningExecution(id, value.agent.id!, NOW) };
}
describe("shared task activity and honest plan", () => {
  it("counts the open and locally hidden active tasks before deriving render rows", () => {
    const entries = Array.from({ length: 7 }, (_, i) => ({ task: workingTask("task-" + i), projectId: "p", projectName: "Project", projectRoot: "C:/project" }));
    const before = JSON.stringify(entries);
    const navigation = taskNavigation(entries, { currentTaskId: "task-0", collapsed: { "task-1": true }, now: NOW });
    expect(navigation.anchor?.task.id).toBe("task-0");
    expect(navigation.counts.current).toBe(7);
    expect(navigation.eligibleGroups.current).toHaveLength(7);
    expect(navigation.groups.current.map(entry => entry.task.id)).toEqual(["task-2", "task-3", "task-4", "task-5", "task-6"]);
    expect(JSON.stringify(entries)).toBe(before);
  });
  it("scopes Home, Sidebar and Companion attention to 72 hours before local hiding without rewriting Browser semantics", () => {
    const entries = [
      task("recent-wait", { status: "waiting-user", lastActivityAt: at(48 * 60 * 60_000) }),
      task("recent-failed", { status: "failed", lastActivityAt: at(TASK_BROWSE_RECENCY_MS) }),
      task("old-wait", { status: "waiting-user", lastActivityAt: at(TASK_BROWSE_RECENCY_MS + 1) }),
      task("old-blocked", { status: "blocked", lastActivityAt: at(8 * 24 * 60 * 60_000) }),
      task("old-running", { lastActivityAt: at(8 * 24 * 60 * 60_000) }),
    ].map(value => ({ task: value, projectId: "p", projectName: "Project", projectRoot: "C:/project" }));
    const before = JSON.stringify(entries);
    const navigation = taskNavigation(entries, { currentTaskId: "recent-wait", collapsed: { "old-wait": true }, now: NOW });
    expect(navigation.counts).toMatchObject({ current: 0, attention: 2, unfinished: 3, all: 5 });
    expect(navigation.eligibleGroups.attention.map(entry => entry.task.id)).toEqual(["recent-wait", "recent-failed"]);
    expect(new Set(navigation.eligibleGroups.unfinished.map(entry => entry.task.id))).toEqual(new Set(["old-wait", "old-blocked", "old-running"]));
    expect(navigation.groups.attention.map(entry => entry.task.id)).toEqual(["recent-failed"]);
    expect(navigation.groups.unfinished.some(entry => entry.task.id === "old-wait")).toBe(false);
    expect(taskGroups(entries, NOW).attention).toHaveLength(4);
    expect(JSON.stringify(entries)).toBe(before);
  });
  it("does not turn an operator's saved message into another request for that operator", () => {
    const pending = task("saved", { status: "waiting-user", unreadUserMessageCount: 1, messageCount: 1 });
    expect(taskNeedsOperatorAction(pending)).toBe(false);
    expect(taskActivityKind(pending, NOW)).toBe("unfinished");
    expect(pending.status).toBe("waiting-user");
    expect(taskNeedsOperatorAction({ ...pending, unreadUserMessageCount: 0 })).toBe(true);
    expect(taskActivityKind({ ...pending, status: "succeeded" }, NOW)).toBe("history");
    expect(taskActivityKind({ ...pending, status: "cancelled" }, NOW)).toBe("history");
    expect(taskActivityKind({ ...pending, status: "blocked" }, NOW)).toBe("attention");
  });
  it("keeps 72-hour browsing separate from 24-hour activity and seven-day inactivity", () => {
    const value = task("old", { lastActivityAt: at(48 * 60 * 60_000), updatedAt: at(0) });
    expect(taskActivityKind(value, NOW)).toBe("unfinished");
    expect(taskInBrowseWindow(value, NOW)).toBe(true);
    expect(taskIsLongInactive(value, NOW)).toBe(false);
    expect(taskInBrowseWindow(task("boundary", { lastActivityAt: at(TASK_BROWSE_RECENCY_MS) }), NOW)).toBe(true);
    expect(taskInBrowseWindow(task("outside", { lastActivityAt: at(TASK_BROWSE_RECENCY_MS + 1) }), NOW)).toBe(false);
    expect(taskIsLongInactive(task("boundary", { lastActivityAt: at(TASK_LONG_INACTIVE_MS) }), NOW)).toBe(false);
    expect(taskIsLongInactive(task("oldest", { lastActivityAt: at(TASK_LONG_INACTIVE_MS + 1) }), NOW)).toBe(true);
  });
  it("cannot refresh business recency through a heartbeat or a newer legacy updatedAt", () => {
    const value = workingTask("quiet", { lastActivityAt: at(TASK_LONG_INACTIVE_MS + 1), updatedAt: at(0),
      agent: { id: "a", name: "Agent A", presence: "online", lastHeartbeatAt: at(0) } });
    expect(taskBusinessUpdatedAt(value)).toBe(value.lastActivityAt);
    expect(taskActivityKind(value, NOW)).toBe("current");
    expect(taskIsLongInactive(value, NOW)).toBe(true);
    expect(taskInBrowseWindow(value, NOW)).toBe(false);
  });
  it("does not promote fresh presence or an expired execution observation into current work", () => {
    const online = task("available", { agent: { id: "a", name: "Agent A", presence: "online", lastHeartbeatAt: at(0) } });
    expect(taskActivityKind(online, NOW)).toBe("unfinished");
    const expired = task("expired", { execution: runningExecution("expired", "a", NOW - 300001) });
    expect(taskActivityKind(expired, NOW)).toBe("unfinished");
  });
  it("uses the actual step count instead of a conflicting Agent-reported denominator", () => {
    const value = { ...task("plan"), steps: [
      { id: "a", title: "Read", status: "succeeded" as const, updatedAt: at(0) },
      { id: "b", title: "Build", status: "running" as const, updatedAt: at(0) },
      { id: "c", title: "Verify", status: "pending" as const, updatedAt: at(0) },
    ] };
    const plan = resolveTaskPlan(value);
    expect(plan).toMatchObject({ loaded: true, total: 3, resolved: 1, completed: 1, currentStep: value.steps[1] });
    expect(value.progress).toEqual({ current: 1, total: 4, label: null });
    expect(resolveTaskPlan({}).loaded).toBe(false);
    expect(resolveTaskPlan({ steps: [] })).toMatchObject({ loaded: true, total: 0, resolved: 0 });
    expect(resolveTaskPlan({ steps: [{ ...value.steps[0]!, status: "skipped" }] })).toMatchObject({ resolved: 1, completed: 0 });
    expect(resolveTaskPlan({ steps: [{ ...value.steps[0]!, status: "failed" }] })).toMatchObject({ resolved: 0, completed: 0 });
  });
});
