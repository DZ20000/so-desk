// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { DesktopTaskArchiveFilter, DesktopTaskWorkspaceSearch, DesktopTaskWorkspaceSnapshot } from "../../../src/shared.js";
import { TaskBrowser } from "../../../src/renderer/features/tasks/TaskBrowser.js";
import { taskWorkspaceQueryKey } from "../../../src/renderer/features/tasks/queries.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { clearFeatureState } from "../../../src/renderer/state/feature-state.js";
import { intents, readRoute } from "../../../src/renderer/state/router.js";
import { activateLocale } from "../../../src/renderer/i18n/index.js";
import { fixture } from "../../../../../tests/integration/task-registry-fixture.js";
import { handleTaskControlRequest } from "../../../../runtime-host/src/task-control-requests.js";
import { createComponentApi, renderFeature } from "../settings/component-harness.js";
import { snapshot, task } from "../overview/fixtures.js";

function reset() {
  queryClient.clear();
  for (const key of ["tasks:browser:filters", "tasks:browser:scroll", "tasks:browser:last-opened", "tasks:browser:organizing", "tasks:browser:advanced"])
    clearFeatureState(key);
  intents.openTasksBrowser();
}
afterEach(() => { cleanup(); queryClient.clear(); vi.useRealTimers(); });

it("searches retained archived messages through the native handler, pages matches and opens the original Task without rewriting it", async () => {
  reset();
  const ui = createComponentApi(), f = await fixture(), now = Date.now();
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now - 120 * 86_400_000);
  const original = f.registry.createTask({ title: "显卡功耗、帧率与联想工具箱", status: "succeeded", agentId: "original-agent", agentName: "Original Agent" }, "history-fixture", f.workspace);
  f.registry.addAgentMessage(original.id, "GPU 仍存在功耗锁定，需要检查驱动。", "assistant", "original-agent", "Original Agent", "history-fixture");
  const exact = f.registry.createTask({ title: "另一历史记录", status: "succeeded", agentId: "exact-agent" }, "history-fixture", f.workspace);
  f.registry.addAgentMessage(exact.id, "已记录 GPU 功耗异常的验证过程。", "assistant", "exact-agent", undefined, "history-fixture");
  for (const value of [original, exact]) f.registry.organizeTasks({ mode: "apply", operation: "archive", projectId: value.projectId,
    tasks: [{ taskId: value.id, expectedUpdatedAt: f.registry.requiredTask(value.id).updatedAt }] });
  const before = JSON.stringify(f.registry.detail(original.id));
  vi.setSystemTime(now);
  f.registry.createTask({ title: "Recent unrelated task", status: "succeeded" }, "history-fixture", f.workspace);
  const controller = { taskWorkspaceSnapshot: f.registry.snapshot.bind(f.registry) } as unknown as Parameters<typeof handleTaskControlRequest>[0];
  const getTaskWorkspace = vi.fn(async (offset = 0, limit = 64, archiveFilter?: DesktopTaskArchiveFilter, search?: DesktopTaskWorkspaceSearch) =>
    handleTaskControlRequest(controller, "tasks.snapshot", { offset, limit: search ? 1 : limit, archiveFilter,
      query: search?.query, searchMode: search?.searchMode, cursor: search?.cursor }, async () => { throw Error("No shell writes"); }));
  const send = vi.fn(), claim = vi.fn(), organize = vi.fn();
  Object.defineProperty(window, "sovereign", { configurable: true, value: { ...ui.api, getTaskWorkspace,
    sendTaskUserMessage: send, claimTask: claim, organizeTasks: organize } });
  queryClient.setQueryData(taskWorkspaceQueryKey(), f.registry.snapshot());
  activateLocale("zh-CN");
  renderFeature(<TaskBrowser active mode="full" />);
  expect(screen.queryByText(original.title)).toBeNull();
  fireEvent.change(screen.getByTestId("task-search"), { target: { value: "GPU 功耗异常" } });
  await screen.findByTestId("task-search-more");
  expect(getTaskWorkspace).toHaveBeenCalledWith(0, 50, "all", { query: "GPU 功耗异常", searchMode: "related", cursor: "start" });
  expect(screen.getAllByTestId("task-entry")).toHaveLength(1);
  fireEvent.click(screen.getByTestId("task-search-more"));
  await waitFor(() => expect(screen.getAllByTestId("task-entry")).toHaveLength(2));
  expect(screen.queryByTestId("task-search-more")).toBeNull();
  expect(screen.getByTestId("task-browser-footer").textContent).toContain("已加载 2 / 2");
  expect(screen.getAllByTestId("task-search-evidence").find(node => node.dataset.taskId === original.id)?.textContent)
    .toMatch(/相关结果.*GPU.*功耗.*未命中：异常.*GPU 仍存在功耗锁定/);
  fireEvent.click(screen.getAllByTestId("task-entry").find(node => node.dataset.taskId === original.id)!);
  expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: original.id });
  expect(JSON.stringify(f.registry.detail(original.id))).toBe(before);
  expect(send).not.toHaveBeenCalled(); expect(claim).not.toHaveBeenCalled(); expect(organize).not.toHaveBeenCalled();
});

it("does not present cached matching titles as history search when an older host ignores query fields", async () => {
  reset(); const ui = createComponentApi(), current = snapshot([task("cached", { title: "GPU 功耗异常" })]);
  Object.defineProperty(window, "sovereign", { configurable: true, value: { ...ui.api, getTaskWorkspace: vi.fn(async () => current) } });
  queryClient.setQueryData(taskWorkspaceQueryKey(), current);
  renderFeature(<TaskBrowser active mode="full" />);
  fireEvent.change(screen.getByTestId("task-search"), { target: { value: "GPU 功耗异常" } });
  await screen.findByText("History search failed. Refresh, or retry after the runtime is updated.");
  expect(screen.queryByTestId("task-entry")).toBeNull();
});

it("keeps every original match reachable while business updates and inserts occur between native search pages", async () => {
  const f = await fixture(), now = Date.now(), principal = "search-cursor-fixture";
  vi.useFakeTimers({ toFake: ["Date"] });
  const tasks = ["alpha", "beta", "gamma"].map((agentId, index) => {
    vi.setSystemTime(now - 120 * 86_400_000 + index * 10);
    const task = f.registry.createTask({ title: agentId, status: "succeeded", agentId }, principal, f.workspace);
    f.registry.addAgentMessage(task.id, "GPU 功耗异常的原始历史", "assistant", agentId, undefined, principal);
    return task;
  });
  const controller = { taskWorkspaceSnapshot: f.registry.snapshot.bind(f.registry) } as unknown as Parameters<typeof handleTaskControlRequest>[0];
  const read = async (cursor = "start") => await handleTaskControlRequest(controller, "tasks.snapshot",
    { offset: 0, limit: 1, archiveFilter: "all", query: "GPU 功耗异常", searchMode: "related", cursor },
    async () => { throw Error("No shell writes"); }) as DesktopTaskWorkspaceSnapshot;
  const first = await read(), ids = first.projects.flatMap(project => project.tasks.map(task => task.id));
  expect(ids).toEqual([tasks[2]!.id]); expect(first.order).toBe("created-desc");
  vi.setSystemTime(now);
  f.registry.updateTask({ taskId: tasks[0]!.id, agentId: "alpha", currentStep: "真实业务更新", summary: "Business state changed after page one" }, principal);
  const inserted = f.registry.createTask({ title: "GPU 功耗异常 newer inserted task", status: "succeeded" }, principal, f.workspace);
  let cursor = first.nextCursor, pages = 1;
  while (cursor) {
    const page = await read(cursor);
    expect(page.totalTaskCount).toBe(3);
    ids.push(...page.projects.flatMap(project => project.tasks.map(task => task.id)));
    cursor = page.nextCursor;
    expect(++pages).toBeLessThan(5);
  }
  expect(ids).toEqual(tasks.toReversed().map(task => task.id));
  expect(new Set(ids).size).toBe(3); expect(ids).not.toContain(inserted.id);
  expect(() => f.registry.snapshot(0, 1, "all", { query: "unrelated", cursor: first.nextCursor! })).toThrow(/bound/);
  expect(() => f.registry.snapshotForWorkspace(f.root, 0, 1, "all", { query: "GPU 功耗异常", searchMode: "related", cursor: first.nextCursor! })).toThrow(/principal/);
});
