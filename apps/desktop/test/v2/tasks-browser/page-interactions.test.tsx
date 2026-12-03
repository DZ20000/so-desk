// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopRunRecord, DesktopRunSummary, DesktopTaskListItem, DesktopTaskArchiveFilter, DesktopTaskWorkspaceSearch } from "../../../src/shared.js";
import { createComponentApi, renderFeature, clearFeatureQueries } from "../settings/component-harness.js";
import { snapshot, task } from "../overview/fixtures.js";
import { TaskBrowser } from "../../../src/renderer/features/tasks/TaskBrowser.js";
import { AllRuns } from "../../../src/renderer/features/tasks/AllRuns.js";
import { taskWorkspaceQueryKey } from "../../../src/renderer/features/tasks/queries.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { clearFeatureState, readFeatureState } from "../../../src/renderer/state/feature-state.js";
import { intents, readRoute, useRoute } from "../../../src/renderer/state/router.js";
import { COLLAPSED_TASKS_KEY, readCollapsedTasks, setTaskCollapsed } from "../../../src/renderer/features/tasks/task-visibility.js";
import { activateLocale } from "../../../src/renderer/i18n/index.js";

function run(id: string, patch: Partial<DesktopRunSummary> = {}): DesktopRunSummary {
  return { schemaVersion: "scr.run/v1", id, kind: "terminal", label: "Read-only verification", workspaceId: "workspace-example",
    state: "succeeded", createdAt: "2026-01-02T12:00:00Z", startedAt: "2026-01-02T12:00:00Z", completedAt: "2026-01-02T12:00:01Z",
    exitCode: 0, signal: null, durationMs: 1000, outputTruncated: false, cancelRequested: false,
    metadata: {}, stdoutBytes: 12, stderrBytes: 0, ...patch };
}
function setup(tasks: readonly DesktopTaskListItem[] = [], runs: readonly DesktopRunSummary[] = [], seed = true) {
  clearFeatureQueries();
  for (const key of ["tasks:browser:filters", "tasks:browser:scroll", "tasks:browser:last-opened", "tasks:browser:unfinished", "tasks:browser:organizing", "tasks:browser:advanced", "tasks:runs:filters", "tasks:runs:scroll"]) clearFeatureState(key);
  for (const id of Object.keys(readCollapsedTasks())) setTaskCollapsed(id, false);
  const f = createComponentApi();
  const state = snapshot(tasks);
  const records = new Map(runs.map(entry => [entry.id, { ...entry, stdout: "Verified output " + entry.id, stderr: "Diagnostic " + entry.id }]));
  const api = { ...f.api,
    getTaskWorkspace: vi.fn(async (_offset = 0, _limit = 64, _archive?: DesktopTaskArchiveFilter, search?: DesktopTaskWorkspaceSearch) => {
      if (search === undefined) return state;
      const matches = tasks.filter(task => task.title.toLowerCase().includes(search.query.toLowerCase())).map(task => ({
        ...task, searchMatch: { kind: "literal" as const, matchedTerms: [search.query], unmatchedTerms: [] },
        matchEvidence: [{ field: "title" as const, term: search.query, excerpt: task.title, truncated: false }],
      }));
      const page = snapshot(matches);
      return { ...page, limit: matches.length, totalProjectCount: matches.length ? 1 : 0, projects: matches.length ? page.projects : [],
        search: { query: search.query, searchMode: search.searchMode ?? "literal" }, order: "created-desc" as const, nextCursor: null };
    }), getRuns: vi.fn(async () => runs),
    getRun: vi.fn(async (id: string): Promise<DesktopRunRecord> => records.get(id) ?? { ...run(id), stdout: "", stderr: "" }),
    cancelRun: vi.fn(async (id: string): Promise<DesktopRunRecord> => {
      const next = { ...(records.get(id) ?? { ...run(id), stdout: "", stderr: "" }), cancelRequested: true };
      records.set(id, next); return next;
    }),
    invokeTool: vi.fn(), startWorkflow: vi.fn(), runPython: vi.fn(), sendTaskUserMessage: vi.fn(), claimTask: vi.fn(), start: vi.fn(), stop: vi.fn(),
  };
  Object.defineProperty(window, "sovereign", { configurable: true, value: api });
  if (seed) queryClient.setQueryData(taskWorkspaceQueryKey(), state);
  intents.openTasksBrowser();
  return { ...f, api };
}
function writes(api: ReturnType<typeof setup>["api"]) {
  return [api.invokeTool, api.startWorkflow, api.runPython, api.sendTaskUserMessage, api.claimTask, api.start, api.stop,
    api.chooseWorkspace, api.chooseProjectWorkspace, api.selectProjectWorkspace, api.setPermissionProfile, api.cancelRun]
    .reduce((count, mock) => count + mock.mock.calls.length, 0);
}
function RoutedBrowser() {
  const route = useRoute();
  if (route.id !== "tasks") return <p>Another page</p>;
  if (route.view === "runs") return <AllRuns active {...(route.runId === undefined ? {} : { runId: route.runId })} />;
  if (route.taskId !== undefined) return <section data-testid="opened-conversation" data-task-id={route.taskId}>
    <button type="button" onClick={() => intents.openTasksBrowser()}>Back to list</button>
  </section>;
  return <TaskBrowser active mode="full" />;
}
async function choose(testId: string, value: string) {
  if (testId.startsWith("task-") && screen.queryByTestId(testId) === null) fireEvent.click(screen.getByTestId("task-more-filters"));
  const trigger = screen.getByTestId(testId);
  expect(trigger.tagName).toBe("BUTTON");
  expect(trigger.getAttribute("aria-haspopup")).toBe("listbox");
  fireEvent.click(trigger);
  const options = within(await screen.findByRole("listbox")).getAllByRole("option");
  const option = options.find(element => element.dataset.value === value);
  expect(option).toBeDefined(); fireEvent.click(option!);
  await waitFor(() => expect(screen.getByTestId(testId).dataset.value).toBe(value));
}
afterEach(() => { cleanup(); clearFeatureQueries(); vi.useRealTimers(); });

describe("TaskBrowser real controls", () => {
  it("bounds the actual search input and retained filter state at 256 characters", async () => {
    const f = setup([task("bounded-search")]);
    renderFeature(<TaskBrowser active mode="full"/>);
    const search = screen.getByTestId("task-search") as HTMLInputElement;
    expect(search.maxLength).toBe(256);
    const oversized = "x".repeat(257);
    fireEvent.change(search, { target: { value: oversized } });
    expect(search.value).toBe(oversized.slice(0, 256));
    expect(readFeatureState<{ search: string }>("tasks:browser:filters")?.search).toBe(search.value);
    fireEvent.click(await screen.findByRole("button", { name: "Clear filters" }));
    expect(search.value).toBe("");
    expect(screen.getByTestId("task-entry").dataset.taskId).toBe("bounded-search");
    expect(writes(f.api)).toBe(0);
  });
  it("opens the exact ID among duplicate titles and supports row keyboard navigation without executing", () => {
    const f = setup([task("first"), task("second")]);
    renderFeature(<RoutedBrowser/>);
    const rows = screen.getAllByTestId("task-entry");
    rows[0]!.focus(); fireEvent.keyDown(rows[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows[1]);
    fireEvent.keyDown(rows[1]!, { key: "Home" }); expect(document.activeElement).toBe(rows[0]);
    fireEvent.keyDown(rows[0]!, { key: "End" }); expect(document.activeElement).toBe(rows[1]);
    fireEvent.click(rows[1]!);
    expect(screen.getByTestId("opened-conversation").dataset.taskId).toBe(rows[1]!.dataset.taskId);
    expect(writes(f.api)).toBe(0);
  });
  it("preserves actual search, project, lane and scroll when opening a task and returning", async () => {
    const f = setup([task("wait-a", { title: "Reply here", status: "waiting-user" }), task("wait-b", { title: "Reply here", status: "waiting-user" }), task("history", { status: "succeeded" })]);
    renderFeature(<RoutedBrowser/>);
    fireEvent.change(screen.getByTestId("task-search"), { target: { value: "Reply" } });
    await choose("task-status-filter", "attention"); await choose("task-project-filter", "project-example");
    const region = document.querySelector<HTMLElement>('[data-region="task-list"]')!;
    Object.defineProperty(region, "clientHeight", { configurable: true, value: 200 });
    region.scrollTop = 137; fireEvent.scroll(region);
    expect(readFeatureState("tasks:browser:scroll")).toBe(137);
    const target = screen.getAllByTestId("task-entry")[1]!;
    const id = target.dataset.taskId;
    fireEvent.click(target); fireEvent.click(screen.getByRole("button", { name: "Back to list" }));
    expect((screen.getByTestId("task-search") as HTMLInputElement).value).toBe("Reply");
    expect(screen.getByTestId("task-status-filter").dataset.value).toBe("attention");
    expect(screen.getByTestId("task-project-filter").dataset.value).toBe("project-example");
    expect(document.querySelector<HTMLElement>('[data-region="task-list"]')!.scrollTop).toBe(137);
    expect(document.activeElement?.getAttribute("data-task-id")).toBe(id);
    expect(writes(f.api)).toBe(0);
  });
  it("keeps terminal outcomes and reported steps without inventing plan steps from progress", async () => {
    const noWork = { currentStep: "", progress: { current: null, total: null, label: null } };
    const f = setup([
      task("completed-short", { ...noWork, status: "succeeded" }),
      task("cancelled-short", { ...noWork, status: "cancelled" }),
      task("reported-step", { ...noWork, status: "succeeded", currentStep: "Keep the reported step" }),
      task("reported-progress", { ...noWork, status: "cancelled", progress: { current: 4, total: 7, label: null } }),
    ]);
    renderFeature(<TaskBrowser active mode="full"/>);
    await choose("task-status-filter", "history");
    const rows = screen.getAllByTestId("task-entry");
    expect(rows).toHaveLength(4);
    const completed = rows.find(row => row.dataset.taskId === "completed-short")!;
    const cancelled = rows.find(row => row.dataset.taskId === "cancelled-short")!;
    for (const [locale, completeLabel, cancelLabel] of [
      ["en", "Completed", "Cancelled"], ["zh-CN", "已完成", "已取消"],
    ] as const) {
      await act(async () => activateLocale(locale));
      expect(within(completed).getByText(completeLabel)).toBeTruthy();
      expect(within(cancelled).getByText(cancelLabel)).toBeTruthy();
      for (const row of [completed, cancelled]) {
        expect(row.textContent).not.toContain("History");
        expect(row.textContent).not.toContain("历史");
      }
      expect(rows.find(row => row.dataset.taskId === "reported-step")!.textContent).toContain("Keep the reported step");
      expect(rows.find(row => row.dataset.taskId === "reported-progress")!.textContent).not.toMatch(/4\s*\/\s*7/);
    }
    expect(completed.dataset.recordedStatus).toBe("succeeded");
    expect(cancelled.dataset.recordedStatus).toBe("cancelled");
    expect(writes(f.api)).toBe(0);
  });
  it("leaves conflicting browser filters unchanged after an exact-ID deep link", async () => {
    const f = setup([task("visible", { title: "Alpha", status: "succeeded" }), task("exact-outside", { title: "Beta" })]);
    renderFeature(<RoutedBrowser/>);
    fireEvent.change(screen.getByTestId("task-search"), { target: { value: "Alpha" } });
    await choose("task-status-filter", "history");
    act(() => intents.openTask("exact-outside"));
    expect(screen.getByTestId("opened-conversation").dataset.taskId).toBe("exact-outside");
    fireEvent.click(screen.getByRole("button", { name: "Back to list" }));
    expect((screen.getByTestId("task-search") as HTMLInputElement).value).toBe("Alpha");
    expect(screen.getByTestId("task-status-filter").dataset.value).toBe("history");
    expect(screen.getAllByTestId("task-entry").map(row => row.dataset.taskId)).toEqual(["visible"]);
    expect(writes(f.api)).toBe(0);
  });
  it("shows older unfinished tasks directly in To continue and retains the filter across unmounts", async () => {
    const f = setup([task("offline", { lastActivityAt: "2020-01-01T00:00:00Z", updatedAt: "2020-01-01T00:00:00Z", agent: { id: "agent-offline", name: "Agent", presence: "offline", lastHeartbeatAt: null } })]);
    const view = renderFeature(<TaskBrowser active mode="simple"/>);
    await choose("task-status-filter", "unfinished");
    expect(screen.queryByTestId("task-project-unfinished")).toBeNull();
    expect(screen.getByTestId("task-entry").dataset.taskId).toBe("offline");
    view.unmount(); renderFeature(<TaskBrowser active mode="simple"/>);
    expect(screen.getByTestId("task-entry").dataset.variant).toBe("list");
    await act(async () => activateLocale("zh-CN"));
    expect(screen.getByRole("tab", { name: "运行记录" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "全部项目 项目" })).toBeTruthy();
    expect(writes(f.api)).toBe(0);
  });
  it("filters via the actual category menu and recovers an empty search with Clear filters", async () => {
    const f = setup([task("maintenance", { category: "maintenance" }), task("development")]);
    renderFeature(<TaskBrowser active mode="full"/>);
    fireEvent.click(screen.getByTestId("task-more-filters"));
    fireEvent.click(screen.getByTestId("task-filter-menu"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Maintenance" }));
    expect(screen.getAllByTestId("task-entry").map(row => row.dataset.taskId)).toEqual(["maintenance"]);
    fireEvent.change(screen.getByTestId("task-search"), { target: { value: "not in the list" } });
    fireEvent.click(await screen.findByRole("button", { name: "Clear filters" }));
    expect(screen.getAllByTestId("task-entry")).toHaveLength(2);
    expect(screen.getByTestId("task-status-filter").dataset.value).toBe("recent");
    expect(writes(f.api)).toBe(0);
  });
  it("collapses and restores one exact task locally without changing task records or invoking the host", async () => {
    const value = task("organize-exact", { title: "Keep this record", status: "running" });
    const before = JSON.stringify(value);
    const f = setup([value, task("organize-other")]);
    renderFeature(<TaskBrowser active mode="full"/>);
    fireEvent.click(screen.getByTestId("task-organize-start"));
    const toggle = () => screen.getAllByTestId("task-organize-toggle").find(button => button.dataset.taskId === value.id)!;
    expect(toggle().textContent).toBe("Collapse");
    fireEvent.click(toggle());
    expect(readCollapsedTasks()[value.id]).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(COLLAPSED_TASKS_KEY)!)).toEqual([value.id]);
    expect(toggle().textContent).toBe("Restore");
    fireEvent.click(screen.getByTestId("task-organize-collapsed"));
    expect(screen.getAllByTestId("task-entry").map(row => row.dataset.taskId)).toEqual([value.id]);
    toggle().focus();
    fireEvent.click(toggle());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("task-organize-all")));
    expect(readCollapsedTasks()[value.id]).toBeUndefined();
    expect(JSON.parse(window.localStorage.getItem(COLLAPSED_TASKS_KEY)!)).toEqual([]);
    fireEvent.click(screen.getByTestId("task-organize-done"));
    expect(screen.getAllByTestId("task-entry")).toHaveLength(2);
    expect(JSON.stringify(value)).toBe(before);
    expect(writes(f.api)).toBe(0);
  });
  it("keeps the row expanded when saving a local collapse preference fails", () => {
    const value = task("save-collapse-failure");
    const f = setup([value]);
    renderFeature(<TaskBrowser active mode="full"/>);
    fireEvent.click(screen.getByTestId("task-organize-start"));
    const save = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Storage full"); });
    fireEvent.click(screen.getByTestId("task-organize-toggle"));
    expect(readCollapsedTasks()[value.id]).toBeUndefined();
    expect(screen.getByTestId("task-organize-toggle").textContent).toBe("Collapse");
    expect(writes(f.api)).toBe(0);
    save.mockRestore();
  });
  it("reports initial read failure instead of showing an empty registry", async () => {
    const f = setup([], [], false); f.api.getTaskWorkspace.mockRejectedValue(new Error("Read unavailable"));
    renderFeature(<TaskBrowser active mode="full"/>);
    await screen.findByText("Tasks could not be loaded.");
    expect(screen.queryByText("No tasks yet. Agents register their work here when they start.")).toBeNull();
    expect(writes(f.api)).toBe(0);
  });
  it("only reads permissions after the menu action and ignores a late result after leaving", async () => {
    const f = setup([task("project-task")]);
    let finish!: (value: Awaited<ReturnType<typeof f.api.readProjectWorkspaces>>) => void;
    f.api.readProjectWorkspaces.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const view = renderFeature(<TaskBrowser active mode="full"/>);
    expect(f.api.readProjectWorkspaces).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("task-range-all"));
    fireEvent.click(screen.getByTestId("task-project-actions"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Permission settings" }));
    expect(f.api.readProjectWorkspaces).toHaveBeenCalledExactlyOnceWith("project-example");
    view.unmount(); act(() => intents.openOverview());
    await act(async () => finish({ projectId: "project-example", selectedWorkspaceId: "active", activeWorkspaceId: "active", workspaces: [] }));
    expect(readRoute()).toEqual({ id: "overview" }); expect(writes(f.api)).toBe(0);
  });
  it("keeps the directory radio choice as a draft until explicit Switch", async () => {
    const f = setup([task("project-task")]);
    const active = f.state().activeDesktopWorkspace!;
    const other = { ...active, id: "workspace-other", root: "C:/Projects/other" };
    const directories = { projectId: "project-example", selectedWorkspaceId: active.id, activeWorkspaceId: active.id, workspaces: [active, other] };
    f.api.readProjectWorkspaces.mockResolvedValue(directories);
    f.api.selectProjectWorkspace.mockResolvedValue({ ...directories, selectedWorkspaceId: other.id, activeWorkspaceId: other.id });
    renderFeature(<TaskBrowser active mode="full"/>);
    fireEvent.click(screen.getByTestId("task-range-all"));
    fireEvent.click(screen.getByTestId("task-project-actions"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Working directory…" }));
    fireEvent.click(await screen.findByRole("radio", { name: other.root }));
    expect(f.api.selectProjectWorkspace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Switch" }));
    await waitFor(() => expect(f.api.selectProjectWorkspace).toHaveBeenCalledExactlyOnceWith("project-example", "workspace-other"));
    expect(f.api.invokeTool).not.toHaveBeenCalled();
  });
});

describe("AllRuns real navigation and records", () => {
  it("opens the actual empty-run surface and returns through the Tasks tab", async () => {
    const f = setup([]); renderFeature(<RoutedBrowser/>);
    fireEvent.click(screen.getByTestId("tasks-view-runs"));
    expect(readRoute()).toEqual({ id: "tasks", view: "runs" });
    expect(screen.getByTestId("all-runs")).toBeTruthy();
    await screen.findByText("No runs yet."); expect(f.api.getRun).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("tasks-view-tasks"));
    expect(screen.getByTestId("task-browser")).toBeTruthy(); expect(writes(f.api)).toBe(0);
  });
  it("shows unassociated runs, filters real enums and opens exact output without replay or execution", async () => {
    const f = setup([task("associated-task")], [run("linked", { metadata: { taskId: "associated-task" } }), run("unassociated", { state: "failed", exitCode: 1 }), ...Array.from({ length: 98 }, (_, index) => run("older-" + index))]);
    renderFeature(<RoutedBrowser/>); fireEvent.click(screen.getByTestId("tasks-view-runs"));
    await waitFor(() => expect(within(screen.getByTestId("all-runs-list")).getAllByRole("button")).toHaveLength(100));
    expect(f.api.getRun).not.toHaveBeenCalled();
    expect(screen.getByText("Showing up to the latest 100 runs in this workspace.")).toBeTruthy();
    await choose("all-runs-project-filter", "unassociated"); await choose("all-runs-status-filter", "failed");
    expect(screen.getByText("Showing up to the latest 100 runs in this workspace.")).toBeTruthy();
    // The visible outcome also supplies the accessible name, exactly once.
    const row = within(screen.getByTestId("all-runs-list")).getByRole("button", {
      name: name => name.includes("Read-only verification") && name.split("Failed").length === 2,
    });
    expect(row.dataset.runId).toBe("unassociated"); fireEvent.click(row);
    expect(readRoute()).toEqual({ id: "tasks", view: "runs", runId: "unassociated" });
    await screen.findByText("Verified output unassociated");
    expect(f.api.getRun).toHaveBeenCalledExactlyOnceWith("unassociated");
    expect(screen.getByTestId("all-runs-detail").dataset.runId).toBe("unassociated");
    fireEvent.click(screen.getByRole("tab", { name: "Errors" }));
    await screen.findByText("Diagnostic unassociated");
    expect(screen.getByTestId("all-runs-project-filter").dataset.value).toBe("unassociated"); expect(writes(f.api)).toBe(0);
  });
  it("only cancels a supported active run after the real control is pressed", async () => {
    const f = setup([], [run("active-run", { state: "running", completedAt: null, exitCode: null, durationMs: null })]);
    renderFeature(<AllRuns active runId="active-run"/>);
    const cancel = await screen.findByRole("button", { name: "Cancel run" });
    expect(f.api.cancelRun).not.toHaveBeenCalled(); fireEvent.click(cancel);
    await waitFor(() => expect(f.api.cancelRun).toHaveBeenCalledExactlyOnceWith("active-run"));
    await screen.findByText("Cancellation requested");
    expect(screen.queryByRole("button", { name: "Cancel run" })).toBeNull();
    expect(f.api.invokeTool).not.toHaveBeenCalled(); expect(f.api.startWorkflow).not.toHaveBeenCalled();
  });
});
