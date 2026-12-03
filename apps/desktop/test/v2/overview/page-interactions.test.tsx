// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearFeatureQueries, renderFeature } from "../settings/component-harness.js";
import { OverviewPage } from "../../../src/renderer/features/overview/index.js";
import { readRoute, takeTaskFocus } from "../../../src/renderer/state/router.js";
import { activateLocale } from "../../../src/renderer/i18n/index.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { readFeatureState } from "../../../src/renderer/state/feature-state.js";
import { taskWorkspaceQueryKey } from "../../../src/renderer/features/tasks/queries.js";
import { setupOverview, task, workingTask } from "./fixtures.js";

afterEach(() => { cleanup(); clearFeatureQueries(); vi.useRealTimers(); });
describe("Overview actual task controls", () => {
  it("opens the exact task ID among duplicate titles without writing or changing the execution workspace", async () => {
    const first = workingTask("first-id"); const second = workingTask("second-id");
    const f = setupOverview([first, second]);
    renderFeature(<OverviewPage active/>);
    const entries = await screen.findAllByTestId("task-entry");
    const target = entries.find(entry => entry.dataset.taskId === second.id)!;
    fireEvent.click(target);
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: second.id });
    expect(takeTaskFocus(second.id)).toBe("conversation");
    expect(f.api.getTaskWorkspace).not.toHaveBeenCalled();
    for (const fn of [f.api.invokeTool, f.api.sendTaskUserMessage, f.api.start, f.api.stop, f.api.claimTask,
      f.api.chooseWorkspace, f.api.chooseProjectWorkspace, f.api.selectProjectWorkspace]) expect(fn).not.toHaveBeenCalled();
  });
  it("focuses the composer only for a waiting-user task with no pending operator acknowledgement", async () => {
    setupOverview([task("reply", { status: "waiting-user", unreadUserMessageCount: 0 }),
      task("pending", { status: "waiting-user", unreadUserMessageCount: 2 })]);
    renderFeature(<OverviewPage active/>);
    const entries = await screen.findAllByTestId("task-entry");
    fireEvent.click(entries.find(entry => entry.dataset.taskId === "reply")!);
    expect(takeTaskFocus("reply")).toBe("composer");
    expect(entries.some(entry => entry.dataset.taskId === "pending")).toBe(false);
    expect(takeTaskFocus("pending")).toBeNull();
    expect(screen.getByTestId("overview-current-count").dataset.count).toBe("0");
  });
  it("shows connection controls first and routes older unfinished work to local organization", async () => {
    const live = workingTask("live");
    const offline = task("offline", { lastActivityAt: "2020-01-01T00:00:00Z", updatedAt: "2020-01-01T00:00:00Z", agent: { id: "offline-agent", name: "Agent", presence: "offline", lastHeartbeatAt: null } });
    setupOverview([live, offline, task("inferred", { source: "inferred" }), task("history", { status: "succeeded" })]);
    const view = renderFeature(<OverviewPage active/>);
    const overview = screen.getByTestId("overview-page");
    expect(overview.firstElementChild).toBe(screen.getByTestId("overview-summary"));
    expect(within(overview).getByTestId("chatgpt-config")).toBeTruthy();
    expect(within(overview).getByTestId("gemini-config")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "In progress · 1" })).toBeTruthy();
    expect(screen.getAllByTestId("task-entry").map(e => e.dataset.taskId)).toEqual(["live"]);
    fireEvent.click(screen.getByTestId("overview-offline-tasks"));
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks" });
    expect(readFeatureState("tasks:browser:organizing")).toBe(true);
    expect(readFeatureState("tasks:browser:filters")).toEqual({ search: "", lane: "all", projectId: "all", category: "all" });
    view.rerender(<OverviewPage active={false}/>);
    expect(screen.queryByTestId("task-entry")).toBeNull();
    view.rerender(<OverviewPage active/>);
    expect(screen.getAllByTestId("task-entry").map(e => e.dataset.taskId)).toEqual(["live"]);
  });
  it("retains a last-loaded task list on read failure and never presents it as an empty state", async () => {
    const f = setupOverview([workingTask("retained")]);
    f.api.getTaskWorkspace.mockRejectedValue(new Error("Not available"));
    renderFeature(<OverviewPage active/>);
    await act(async () => { await queryClient.refetchQueries({ queryKey: taskWorkspaceQueryKey() }); });
    await screen.findByText("Tasks could not be refreshed. The last loaded list is shown.");
    expect(screen.getByTestId("task-entry").dataset.taskId).toBe("retained");
    expect(screen.queryByText("No active tasks yet")).toBeNull();
  });
  it("shows unavailable rather than empty when the first task read fails", async () => {
    const f = setupOverview([], [], false); f.api.getTaskWorkspace.mockRejectedValue(new Error("Not available"));
    renderFeature(<OverviewPage active/>);
    await screen.findByText("Tasks are unavailable");
    expect(screen.queryByText("No active tasks yet")).toBeNull();
  });
  it("uses a compact single task list in Simple and changes language without re-executing work", async () => {
    const f = setupOverview([workingTask("simple-task")]);
    renderFeature(<OverviewPage active mode="simple"/>);
    expect(screen.queryByTestId("overview-connections")).toBeNull();
    expect(screen.getByTestId("connection-summary")).toBeTruthy();
    expect(screen.getByTestId("task-entry").dataset.variant).toBe("activity");
    await act(async () => { activateLocale("zh-CN"); });
    expect(screen.getByRole("heading", { name: "进行中 · 1" })).toBeTruthy();
    fireEvent.click(within(screen.getByTestId("overview-page")).getByTestId("task-entry"));
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: "simple-task" });
    expect(f.api.invokeTool).not.toHaveBeenCalled();
    expect(f.api.sendTaskUserMessage).not.toHaveBeenCalled();
  });
  it("does not tell the operator to reply when their saved message is awaiting acknowledgement", () => {
    setupOverview([task("waiting-saved", { status: "waiting-user", currentStep: "", progress: { current: null, total: null, label: null },
      unreadUserMessageCount: 2 })]);
    renderFeature(<OverviewPage active/>);
    expect(screen.queryByTestId("task-entry")).toBeNull();
    expect(screen.getByTestId("overview-current-count").dataset.count).toBe("0");
    expect(screen.queryByTestId("overview-attention-count")).toBeNull();
    fireEvent.click(screen.getByTestId("overview-all-tasks"));
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks" });
  });
  it("keeps terminal follow-up records out of the current and user-attention lists", () => {
    setupOverview([task("completed-followup", { status: "succeeded", currentStep: "", progress: { current: null, total: null, label: null },
      unreadUserMessageCount: 1 })]);
    renderFeature(<OverviewPage active mode="simple"/>);
    expect(screen.queryByTestId("task-entry")).toBeNull();
    expect(screen.getByTestId("overview-current-count").dataset.count).toBe("0");
    expect(screen.queryByTestId("overview-attention-count")).toBeNull();
    fireEvent.click(screen.getByTestId("overview-all-tasks"));
    expect(readFeatureState("tasks:browser:filters")).toEqual({ search: "", lane: "recent", projectId: "all", category: "all" });
  });
  it("labels real self-reported work and never turns progress totals into plan steps", async () => {
    setupOverview([workingTask("progress-only"), workingTask("progress-with-pending", { unreadUserMessageCount: 2 })]);
    renderFeature(<OverviewPage active/>);
    const rows = screen.getAllByTestId("task-entry");
    const ordinary = rows.find(row => row.dataset.taskId === "progress-only")!.closest(".tasks-row-card")!;
    const pending = rows.find(row => row.dataset.taskId === "progress-with-pending")!.closest(".tasks-row-card")!;
    for (const [locale, acknowledgement] of [["en", "2 awaiting acknowledgement"], ["zh-CN", "2 条等待确认"]] as const) {
      await act(async () => { activateLocale(locale); });
      expect(ordinary.textContent).not.toMatch(/4\s*\/\s*7/);
      expect(pending.textContent).not.toMatch(/4\s*\/\s*7/);
      expect(pending.textContent?.split(acknowledgement)).toHaveLength(2);
      expect(ordinary.textContent).toContain("Connect project views");
      expect(ordinary.querySelector('[data-source="reported-step"]')).toBeTruthy();
    }
  });
  it("shows business update time without substituting a newer communication heartbeat", () => {
    setupOverview([task("heartbeat-only", { lastActivityAt: null, updatedAt: "2020-01-01T00:00:00Z" })]);
    renderFeature(<OverviewPage active/>);
    expect(screen.queryByTestId("task-entry")).toBeNull();
    expect(screen.getByTestId("overview-current-count").dataset.count).toBe("0");
    expect(screen.getByTestId("overview-backlog").textContent).toContain("1 older unfinished task");
  });
  it("workspace Manage navigates to the current workspace security view without selecting or switching it", () => {
    const f = setupOverview([]);
    renderFeature(<OverviewPage active/>);
    fireEvent.click(screen.getByTestId("overview-manage-workspace"));
    expect(readRoute()).toEqual({ id: "settings", section: "security", workspaceId: f.state().activeDesktopWorkspace?.id });
    expect(f.api.chooseWorkspace).not.toHaveBeenCalled();
    expect(f.api.selectProjectWorkspace).not.toHaveBeenCalled();
  });
});
