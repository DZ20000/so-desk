// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { DesktopTaskListItem, DesktopTaskOrganizationCommand, DesktopTaskOrganizationResult, DesktopTaskWorkspaceSnapshot, TaskOrganizationItem } from "../../../src/shared.js";
import { TaskBrowser } from "../../../src/renderer/features/tasks/TaskBrowser.js";
import { TaskDuplicateDialog } from "../../../src/renderer/features/tasks/TaskDuplicateDialog.js";
import { TaskOrganization } from "../../../src/renderer/features/tasks/TaskOrganization.js";
import { ToastRegion } from "../../../src/renderer/ui/feedback.js";
import { taskWorkspaceQueryKey } from "../../../src/renderer/features/tasks/queries.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { clearFeatureState } from "../../../src/renderer/state/feature-state.js";
import { intents, readRoute } from "../../../src/renderer/state/router.js";
import { activateLocale } from "../../../src/renderer/i18n/index.js";
import { createComponentApi, renderFeature } from "../settings/component-harness.js";
import { snapshot, task } from "../overview/fixtures.js";
import { deferred } from "../tasks-domain/fixtures.js";

const at = "2026-01-02T12:00:00.000Z", later = "2026-01-02T12:01:00.000Z", projectId = "project-example";
function item(id: string, eligible = true, updatedAt = at): TaskOrganizationItem {
  return { ref: { taskId: id, expectedUpdatedAt: updatedAt }, title: "Record " + id, status: "succeeded",
    archivedAt: null, mergedIntoTaskId: null, agentId: "agent-test", agentName: "Agent",
    eligible, reasons: eligible ? [] : ["pending-user-messages"] };
}
function response(input: DesktopTaskOrganizationCommand, items: readonly TaskOrganizationItem[], eligible = items.filter(row => row.eligible).map(row => row.ref.taskId)): DesktopTaskOrganizationResult {
  return { schemaVersion: "scr.task-organization/v1", mode: input.mode, operation: input.operation, projectId: input.projectId,
    observedAt: at, examinedTaskCount: items.length, eligibleTaskIds: eligible,
    appliedTaskIds: input.mode === "apply" ? input.tasks.map(ref => ref.taskId) : [], items };
}
function page(tasks: readonly DesktopTaskListItem[], limit = 64) {
  const base = snapshot(tasks);
  return { ...base, revision: 1, limit, totalProjectCount: tasks.length === 0 ? 0 : 1,
    projects: tasks.length === 0 ? [] : base.projects.map(project => ({ ...project, activeTaskCount: 0, onlineAgentCount: 0 })) };
}
function setup(initial: readonly DesktopTaskListItem[] = [task("current")]) {
  queryClient.clear();
  for (const key of ["tasks:browser:filters", "tasks:browser:scroll", "tasks:browser:last-opened", "tasks:browser:organizing", "tasks:browser:organization-view"]) clearFeatureState(key);
  const fixture = createComponentApi();
  const current = page(initial);
  const api = { ...fixture.api,
    getTaskWorkspace: vi.fn(async (_offset?: number, _limit?: number, _filter?: "unarchived" | "archived" | "all"): Promise<DesktopTaskWorkspaceSnapshot> => current),
    organizeTasks: vi.fn(async (input: DesktopTaskOrganizationCommand) => response(input, [])),
    sendTaskUserMessage: vi.fn(), acknowledgeTaskMessage: vi.fn(), consumeTaskCoordination: vi.fn(), claimTask: vi.fn(), invokeTool: vi.fn(),
  };
  Object.defineProperty(window, "sovereign", { configurable: true, value: api });
  queryClient.setQueryData(taskWorkspaceQueryKey(), current);
  intents.openTasksBrowser();
  return { ...fixture, api, current };
}
function show(view: "archive" | "history") {
  renderFeature(<TaskBrowser active mode="full" />);
  fireEvent.click(screen.getByTestId("task-organize-start"));
  fireEvent.click(screen.getByTestId("task-organization-" + view));
}
function applyCalls(api: ReturnType<typeof setup>["api"]) {
  return api.organizeTasks.mock.calls.map(([input]) => input).filter(input => input.mode === "apply");
}
function expectNoTaskWork(api: ReturnType<typeof setup>["api"]) {
  for (const fn of [api.sendTaskUserMessage, api.acknowledgeTaskMessage, api.consumeTaskCoordination, api.claimTask, api.invokeTool]) expect(fn).not.toHaveBeenCalled();
}
afterEach(() => { cleanup(); queryClient.clear(); });

it("previews the whole project beyond the cached list and applies only the explicit eligible refs", async () => {
  const f = setup(Array.from({ length: 64 }, (_, index) => task("cached-" + index)));
  const rows = Array.from({ length: 80 }, (_, index) => item("reviewed-" + index, index < 73));
  let archived = false;
  f.api.organizeTasks.mockImplementation(async input => {
    if (input.mode === "apply") { archived = true; return response(input, rows); }
    return response(input, archived ? [] : rows);
  });
  show("archive");
  await waitFor(() => expect(screen.getByTestId("task-archive-count").textContent).toBe("73 can be archived · 7 stay in the task list"));
  expect(f.api.organizeTasks.mock.calls[0]?.[0]).toEqual({ mode: "preview", operation: "archive", projectId });
  expect(screen.getAllByTestId("task-organization-item")).toHaveLength(80);
  expect(screen.getAllByText(/Waiting user messages/)).toHaveLength(7);
  expect(applyCalls(f.api)).toEqual([]);
  await act(async () => activateLocale("zh-CN"));
  expect(screen.getByTestId("task-archive-count").textContent).toBe("可归档 73 项 · 7 项保留在任务列表");
  fireEvent.click(screen.getByTestId("task-archive-apply"));
  await waitFor(() => expect(applyCalls(f.api)).toEqual([{ mode: "apply", operation: "archive", projectId, tasks: rows.slice(0, 73).map(row => row.ref) }]));
  await waitFor(() => expect(screen.getByTestId("task-archive-count").textContent).toBe("可归档 0 项 · 0 项保留在任务列表"));
  expect(readRoute()).toEqual({ id: "tasks", view: "tasks" });
  expectNoTaskWork(f.api);
});

it("requires a refreshed review after a stale apply and never retries the write automatically", async () => {
  const f = setup();
  let reads = 0;
  f.api.organizeTasks.mockImplementation(async input => {
    if (input.mode === "apply") throw new Error("Task state changed");
    return response(input, [item("reviewed", true, reads++ === 0 ? at : later)]);
  });
  show("archive");
  await waitFor(() => expect((screen.getByTestId("task-archive-apply") as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByTestId("task-archive-apply"));
  await screen.findByText(/Task state changed/);
  expect(applyCalls(f.api)).toHaveLength(1);
  expect((screen.getByTestId("task-archive-apply") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByTestId("task-archive-refresh"));
  await waitFor(() => expect((screen.getByTestId("task-archive-apply") as HTMLButtonElement).disabled).toBe(false));
  expect(applyCalls(f.api)).toHaveLength(1);
  fireEvent.click(screen.getByTestId("task-archive-apply"));
  await waitFor(() => expect(applyCalls(f.api)).toHaveLength(2));
  expect(applyCalls(f.api)[1]).toEqual({ mode: "apply", operation: "archive", projectId, tasks: [{ taskId: "reviewed", expectedUpdatedAt: later }] });
  expectNoTaskWork(f.api);
});

it("restores the selected history record among duplicate titles without selecting a different conversation", async () => {
  const f = setup();
  let archived = [task("history-a", { title: "Same title", status: "succeeded", archivedAt: at, updatedAt: at }),
    task("history-b", { title: "Same title", status: "cancelled", archivedAt: at, updatedAt: later })];
  f.api.getTaskWorkspace.mockImplementation(async (_offset, _limit, filter) => filter === "archived" ? page(archived, 50) : f.current);
  f.api.organizeTasks.mockImplementation(async input => {
    if (input.mode === "apply") archived = archived.filter(row => !input.tasks.some(ref => ref.taskId === row.id));
    return response(input, []);
  });
  show("history");
  await waitFor(() => expect(screen.getAllByTestId("task-history-row")).toHaveLength(2));
  const target = screen.getAllByTestId("task-history-row").find(row => row.dataset.taskId === "history-b")!;
  fireEvent.click(within(target).getByTestId("task-history-restore"));
  await waitFor(() => expect(screen.getAllByTestId("task-history-row")).toHaveLength(1));
  expect(applyCalls(f.api)).toEqual([{ mode: "apply", operation: "restore", projectId, tasks: [{ taskId: "history-b", expectedUpdatedAt: later }] }]);
  expect(readRoute()).toEqual({ id: "tasks", view: "tasks" });
  fireEvent.click(screen.getByTestId("task-history-open"));
  expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: "history-a" });
  expectNoTaskWork(f.api);
});

it("keeps loaded history and the restore action alive while refreshed pages are pending, then shows success", async () => {
  const f = setup();
  let archived = Array.from({ length: 51 }, (_, index) =>
    task("history-" + index, { title: "History record " + index, status: "succeeded", archivedAt: at, updatedAt: at }));
  const refreshed = deferred<DesktopTaskWorkspaceSnapshot>();
  let restored = false;
  const historyPage = (offset: number): DesktopTaskWorkspaceSnapshot => {
    const rows = archived.slice(offset, offset + 50);
    const result = page(rows, rows.length);
    return { ...result, offset, totalTaskCount: archived.length,
      nextOffset: offset + rows.length < archived.length ? offset + rows.length : null,
      projects: result.projects.map(project => ({ ...project, taskCount: archived.length })) };
  };
  f.api.getTaskWorkspace.mockImplementation(async (offset = 0, _limit, filter) => {
    if (filter !== "archived") return f.current;
    return restored && offset === 0 ? refreshed.promise : historyPage(offset);
  });
  f.api.organizeTasks.mockImplementation(async input => {
    archived = archived.filter(row => input.mode !== "apply" || !input.tasks.some(ref => ref.taskId === row.id));
    restored = true;
    return response(input, []);
  });
  renderFeature(<>
    <TaskOrganization view="history" active projects={[{ id: projectId, name: "Example" }]}
      projectId={projectId} onProjectChange={vi.fn()} />
    <ToastRegion />
  </>);
  for (const button of screen.queryAllByRole("button", { name: "Dismiss notification" })) fireEvent.click(button);
  const successMessage = "Task restored with its recorded outcome.";
  expect(screen.queryByText(successMessage)).toBeNull();
  await waitFor(() => expect(screen.getAllByTestId("task-history-row")).toHaveLength(50));
  fireEvent.click(screen.getByTestId("task-history-more"));
  await waitFor(() => expect(screen.getAllByTestId("task-history-row")).toHaveLength(51));
  const sourceRow = screen.getAllByTestId("task-history-row").find(row => row.dataset.taskId === "history-0")!;
  const restoreButton = within(sourceRow).getByTestId("task-history-restore") as HTMLButtonElement;
  fireEvent.click(restoreButton);
  await waitFor(() => expect(f.api.getTaskWorkspace.mock.calls.filter(([, , filter]) => filter === "archived")).toHaveLength(3));
  await waitFor(() => {
    expect(screen.getAllByTestId("task-history-row")).toHaveLength(51);
    expect(sourceRow.isConnected).toBe(true);
    expect(restoreButton.disabled).toBe(true);
    expect(within(restoreButton).getByRole("img", { name: "Working…" })).toBeDefined();
  });
  expect(screen.queryByText(successMessage)).toBeNull();

  await act(async () => { refreshed.resolve(historyPage(0)); });
  const notification = await screen.findByText(successMessage);
  await waitFor(() => expect(screen.getAllByTestId("task-history-row").map(row => row.dataset.taskId)).toEqual(
    Array.from({ length: 50 }, (_, index) => "history-" + (index + 1))));
  expect(screen.queryByTestId("task-history-more")).toBeNull();
  expect(f.api.getTaskWorkspace.mock.calls.filter(([, , filter]) => filter === "archived")).toEqual([
    [0, 50, "archived"], [50, 50, "archived"], [0, 50, "archived"],
  ]);
  expect(applyCalls(f.api)).toEqual([{ mode: "apply", operation: "restore", projectId,
    tasks: [{ taskId: "history-0", expectedUpdatedAt: at }] }]);
  expectNoTaskWork(f.api);
  fireEvent.click(within(notification.closest('[role="status"]')!).getByRole("button", { name: "Dismiss notification" }));
});

it("links an explicitly chosen main task using both refs from the same fresh preview", async () => {
  const f = setup();
  const source = task("duplicate", { status: "succeeded", archivedAt: at, updatedAt: at });
  const targetA = task("main-a", { title: "Main task", status: "succeeded", updatedAt: at, agent: { ...source.agent, name: "Reviewer A" } });
  const targetB = task("main-b", { title: "Main task", status: "succeeded", updatedAt: at, agent: { ...source.agent, name: "Reviewer B" } });
  f.api.getTaskWorkspace.mockImplementation(async (_offset, _limit, filter) => filter === "archived" ? page([source], 50) : filter === "all" ? page([source, targetA, targetB], 50) : f.current);
  f.api.organizeTasks.mockImplementation(async input => response(input, [
    { ...item("duplicate", true, later), archivedAt: at }, item("main-b", true, later),
  ], ["duplicate"]));
  show("history");
  fireEvent.click(await screen.findByTestId("task-history-link"));
  const dialog = await screen.findByRole("dialog", { name: "Mark duplicate task" });
  expect((within(dialog).getByTestId("task-link-apply") as HTMLButtonElement).disabled).toBe(true);
  await waitFor(() => expect(f.api.getTaskWorkspace).toHaveBeenCalledWith(0, 50, "all"));
  fireEvent.click(within(dialog).getByTestId("task-link-target"));
  const options = within(await screen.findByRole("listbox")).getAllByRole("option");
  const target = options.find(option => option.dataset.value === "main-b")!;
  expect(target.textContent).toContain("Reviewer B");
  fireEvent.click(target);
  await waitFor(() => expect((within(dialog).getByTestId("task-link-apply") as HTMLButtonElement).disabled).toBe(false));
  expect(f.api.organizeTasks).toHaveBeenCalledWith({ mode: "preview", operation: "link", projectId, taskIds: ["duplicate"], targetTaskId: "main-b" });
  expect(applyCalls(f.api)).toEqual([]);
  fireEvent.click(within(dialog).getByTestId("task-link-apply"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(applyCalls(f.api)).toEqual([{ mode: "apply", operation: "link", projectId,
    tasks: [{ taskId: "duplicate", expectedUpdatedAt: later }], target: { taskId: "main-b", expectedUpdatedAt: later } }]);
  expectNoTaskWork(f.api);
});

it("keeps local collapse available when an older transport has no organization method", async () => {
  const f = setup();
  Reflect.deleteProperty(f.api, "organizeTasks");
  show("archive");
  expect(screen.getByText(/Update the local runtime/)).toBeDefined();
  fireEvent.click(screen.getByTestId("task-organization-local"));
  expect(screen.getByTestId("task-organize-toggle")).toBeDefined();
  expectNoTaskWork(f.api);
});

it("merges only after an explicit preview and confirmation, then opens the reviewed main Task", async () => {
  const f = setup(), close = vi.fn();
  const source = task("source", { status: "succeeded", updatedAt: at });
  const target = task("main", { title: "Main conversation", status: "succeeded", updatedAt: at });
  f.api.getTaskWorkspace.mockImplementation(async () => page([source, target], 50));
  f.api.organizeTasks.mockImplementation(async input => response(input, [item(source.id, true, later), item(target.id, true, later)], [source.id]));
  renderFeature(<TaskDuplicateDialog source={{ taskId: source.id, title: source.title, status: source.status,
    projectId, projectName: "Example" }} operation="merge" onClose={close} />);
  const dialog = await screen.findByTestId("task-merge-dialog");
  expect((within(dialog).getByTestId("task-link-apply") as HTMLButtonElement).disabled).toBe(true);
  await waitFor(() => expect(f.api.getTaskWorkspace).toHaveBeenCalledWith(0, 50, "all"));
  fireEvent.click(within(dialog).getByTestId("task-link-target"));
  fireEvent.click(within(await screen.findByRole("listbox")).getAllByRole("option").find(option => option.dataset.value === target.id)!);
  await waitFor(() => expect((within(dialog).getByTestId("task-link-apply") as HTMLButtonElement).disabled).toBe(false));
  expect(f.api.organizeTasks).toHaveBeenCalledWith({ mode: "preview", operation: "merge", projectId, taskIds: [source.id], targetTaskId: target.id });
  expect(applyCalls(f.api)).toEqual([]);
  fireEvent.click(within(dialog).getByTestId("task-link-apply"));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(applyCalls(f.api)).toEqual([{ mode: "apply", operation: "merge", projectId,
    tasks: [{ taskId: source.id, expectedUpdatedAt: later }], target: { taskId: target.id, expectedUpdatedAt: later } }]);
  expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: target.id });
  expectNoTaskWork(f.api);
});
