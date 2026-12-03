import { vi } from "vitest";
import type { DesktopPendingApproval, DesktopTaskListItem, DesktopTaskWorkspaceSnapshot } from "../../../src/shared.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { taskWorkspaceQueryKey } from "../../../src/renderer/features/tasks/queries.js";
import { clearFeatureState } from "../../../src/renderer/state/feature-state.js";
import { intents } from "../../../src/renderer/state/router.js";
import { createComponentApi } from "../settings/component-harness.js";
import { runningExecution } from "../tasks-domain/fixtures.js";

let sequence = 0;
export function task(id: string, patch: Partial<DesktopTaskListItem> = {}): DesktopTaskListItem {
  return { id, title: "Build task centre", category: "development", status: "running", source: "agent",
    summaryPreview: "", currentStep: "Connect project views", progress: { current: 4, total: 7, label: null },
    agent: { id: "agent-test", name: "Agent", presence: "online", lastHeartbeatAt: new Date().toISOString() },
    lastActivityLabel: null, lastActivityAt: new Date().toISOString(), unreadUserMessageCount: 0, coordinationPendingCount: 0,
    messageCount: 2, updatedAt: new Date().toISOString(), ...patch };
}
/** Explicit evidence for tests that exercise currently running work rather than an available conversation. */
export function workingTask(id: string, patch: Partial<DesktopTaskListItem> = {}): DesktopTaskListItem {
  const value = task(id, patch);
  return { ...value, execution: runningExecution(id, value.agent.id ?? "fixture-agent") };
}
export function snapshot(tasks: readonly DesktopTaskListItem[]): DesktopTaskWorkspaceSnapshot {
  return { schemaVersion: "scr.task-workspace/v1", generatedAt: new Date().toISOString(), revision: ++sequence,
    offset: 0, limit: 64, totalTaskCount: tasks.length, totalProjectCount: 1, nextOffset: null,
    projects: [{ id: "project-example", name: "Example", root: "C:/Projects/example", status: "active", taskCount: tasks.length,
      activeTaskCount: tasks.filter(value => value.execution?.state === "running").length, attentionTaskCount: 0, onlineAgentCount: 1, updatedAt: new Date().toISOString(), tasks }] };
}
export function approval(id = "approval-exact"): DesktopPendingApproval {
  return { id, phase: "active", toolName: "files.replace", title: "Read workspace image", message: "Review", detail: "One file",
    requestedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300_000).toISOString(), burstDetected: false,
    context: { requesterId: "agent-example", workspaceId: "project-example", permissionLevel: "workspace", destructive: false,
      sideEffect: "read image", target: { kind: "path", value: "images/example.png" } } };
}
export function setupOverview(tasks: readonly DesktopTaskListItem[], approvals: readonly DesktopPendingApproval[] = [], seed = true) {
  queryClient.clear();
  clearFeatureState("overview:unfinished-expanded");
  intents.openOverview();
  const current = snapshot(tasks);
  const fixture = createComponentApi({ approvals });
  const api = { ...fixture.api,
    getTaskWorkspace: vi.fn(async () => current), getTaskDetail: vi.fn(),
    invokeTool: vi.fn(), sendTaskUserMessage: vi.fn(), start: vi.fn(), stop: vi.fn(), claimTask: vi.fn(),
  };
  Object.defineProperty(window, "sovereign", { configurable: true, value: api });
  if (seed) queryClient.setQueryData(taskWorkspaceQueryKey(), current);
  return { ...fixture, api, snapshot: current };
}
