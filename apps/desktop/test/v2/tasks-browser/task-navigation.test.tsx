// @vitest-environment jsdom
import { act, cleanup, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearFeatureQueries, renderFeature } from "../settings/component-harness.js";
import { Sidebar } from "../../../src/renderer/app/shell/Sidebar.js";
import { WorkbenchMenu } from "../../../src/renderer/app/shell/WorkbenchMenu.js";
import { useShellShortcuts } from "../../../src/renderer/app/shell/shortcuts.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { intents, readRoute } from "../../../src/renderer/state/router.js";
import { readFeatureState, writeFeatureState } from "../../../src/renderer/state/feature-state.js";
import { taskWorkspaceQueryKey } from "../../../src/renderer/features/tasks/queries.js";
import { readCollapsedTasks, setTaskCollapsed } from "../../../src/renderer/features/tasks/task-visibility.js";
import { parseCollapsedTasks } from "../../../src/renderer/features/tasks/task-visibility.js";
import { parseSidebarPreferences, readSidebarPreferences, setTaskPinned, SIDEBAR_PREFERENCES_KEY } from "../../../src/renderer/app/shell/sidebar-preferences.js";
import { setupOverview, snapshot, task, workingTask } from "../overview/fixtures.js";
import { detail } from "../tasks-domain/fixtures.js";

afterEach(() => {
  cleanup(); clearFeatureQueries();
  for (const id of readSidebarPreferences().pinnedTaskIds) setTaskPinned(id, false);
  for (const id of Object.keys(readCollapsedTasks())) setTaskCollapsed(id, false);
});

describe("Task navigation across real list updates", () => {
  it("reads the right-clicked task's registered destinations only when its menu opens", async () => {
    const {api} = setupOverview([task("target"),task("reading")]);
    const codex = {kind:"codex",title:"Development",url:"codex://threads/11111111-2222-4333-8444-555555555555",lastUsedAt:"2026-11-28T01:00:00Z"} as const;
    const chatgpt = {kind:"chatgpt",title:"Verification",url:"https://chatgpt.com/c/99999999-8888-4777-8666-555555555555",lastUsedAt:"2026-11-27T01:00:00Z"} as const;
    api.getTaskDetail.mockResolvedValue({...detail("target"),relatedConversations:[codex,chatgpt]});
    const opener = vi.fn(async () => {});
    Object.assign(api, {openRelatedConversation:opener});
    intents.openTask("reading");
    renderFeature(<Sidebar route={{id:"tasks",view:"tasks",taskId:"reading"}} rail={false}/>);
    expect(api.getTaskDetail).not.toHaveBeenCalled();
    const row=screen.getAllByTestId("task-entry").find(e=>e.dataset.taskId==="target")!;
    fireEvent.contextMenu(row);
    expect((await screen.findByText("Development · Codex")).closest("[role=menuitem]")?.getAttribute("data-key")).toBe("copy-current");
    expect(api.getTaskDetail).toHaveBeenCalledWith("target",1);
    // Chromium retargets pointer events outside the modal popover's inert subtree to body.
    for (const target of [document.body, screen.getByTestId("underlay"), screen.getByRole("menu"), screen.getByText("Development · Codex")]) {
      const repeated = createEvent.contextMenu(target);
      fireEvent(target, repeated);
      expect(repeated.defaultPrevented).toBe(true);
    }
    const textField = document.createElement("input");
    document.body.append(textField);
    const editing = createEvent.contextMenu(textField);
    fireEvent(textField, editing);
    expect(editing.defaultPrevented).toBe(false);
    textField.remove();
    fireEvent.click(screen.getByRole("menuitem",{name:"Related conversations"}));
    fireEvent.click(await screen.findByRole("menuitem",{name:"Verification · ChatGPT"}));
    await waitFor(()=>expect(opener).toHaveBeenCalledWith("target",chatgpt.url));
    const closed = createEvent.contextMenu(document.body);
    fireEvent(document.body, closed);
    expect(closed.defaultPrevented).toBe(false);
    expect(readRoute()).toEqual({id:"tasks",view:"tasks",taskId:"reading"});
  });
  it("keeps the open and completed conversations reachable without changing task state", () => {
    const active = task("anchor-exact", { title: "Open conversation" });
    const recent = task("recent-offline", { agent: { id: "recent-agent", name: "Agent", presence: "offline", lastHeartbeatAt: null } });
    const old = task("older-work", { lastActivityAt: "2020-01-01T00:00:00Z", updatedAt: "2020-01-01T00:00:00Z",
      agent: { id: "old-agent", name: "Agent", presence: "offline", lastHeartbeatAt: null } });
    const waiting = task("waiting-old", { status: "waiting-user", updatedAt: "2020-01-01T00:00:00Z",
      lastActivityAt: "2020-01-01T00:00:00Z", agent: old.agent });
    const f = setupOverview([active, recent, old, waiting]);
    intents.openTask(active.id);
    const view = renderFeature(<Sidebar route={{ id: "tasks", view: "tasks", taskId: active.id }} rail={false}/>);
    expect(screen.getByTestId("sidebar-current-count").dataset.count).toBe("4");
    expect(within(screen.getByTestId("sidebar-live-tasks")).getAllByTestId("task-entry").map(row => row.dataset.taskId).sort()).toEqual([active.id, recent.id, old.id, waiting.id].sort());
    expect(screen.queryByTestId("sidebar-attention-link")).toBeNull();
    expect(screen.queryByTestId("sidebar-attention-tasks")).toBeNull();
    expect(screen.queryByTestId("sidebar-current-conversation")).toBeNull();
    act(() => {
      queryClient.setQueryData(taskWorkspaceQueryKey(), snapshot([{ ...active, status: "cancelled", agent: old.agent,
        updatedAt: "2020-01-01T00:00:00Z", lastActivityAt: "2020-01-01T00:00:00Z" }, recent, old, waiting]));
      setTaskCollapsed(active.id, true);
    });
    view.rerender(<Sidebar route={{ id: "tasks", view: "tasks", taskId: active.id }} rail={false}/>);
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: active.id });
    expect(screen.getByTestId("sidebar-current-count").dataset.count).toBe("4");
    expect(within(screen.getByTestId("sidebar-live-tasks")).getAllByTestId("task-entry").map(row => row.dataset.taskId).sort()).toEqual([active.id, recent.id, old.id, waiting.id].sort());
    writeFeatureState("tasks:browser:organizing", true);
    writeFeatureState("tasks:browser:filters", { search: "old filter", projectId: "wrong-project", category: "research", lane: "history" });
    renderFeature(<WorkbenchMenu route={readRoute()} compact={false}/>);
    fireEvent.click(screen.getByTestId("shell-menu"));
    fireEvent.click(screen.getByTestId("sidebar-all-conversations"));
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks" });
    expect(readFeatureState("tasks:browser:organizing")).toBe(true);
    expect(readFeatureState("tasks:browser:filters")).toEqual({ search: "old filter", projectId: "wrong-project", category: "research", lane: "history" });
    expect(f.api.claimTask).not.toHaveBeenCalled();
    expect(f.api.sendTaskUserMessage).not.toHaveBeenCalled();
    expect(f.api.invokeTool).not.toHaveBeenCalled();
  });

  it("steps through the visible groups without cycling the movable anchor or opening collapsed tasks", () => {
    const recentAt = new Date().toISOString();
    const a = workingTask("step-a", { updatedAt: recentAt, lastActivityAt: recentAt });
    const b = workingTask("step-b", { updatedAt: recentAt, lastActivityAt: recentAt });
    const c = workingTask("step-c", { updatedAt: recentAt, lastActivityAt: recentAt });
    const waiting = task("step-waiting", { status: "waiting-user" });
    const f = setupOverview([a, b, c, waiting]);
    setTaskCollapsed(b.id, true);
    intents.openTask(a.id);
    function Shortcuts() { useShellShortcuts(); return null; }
    renderFeature(<Shortcuts />);
    fireEvent.keyDown(window, { key: "ArrowDown", altKey: true });
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: c.id });
    fireEvent.keyDown(window, { key: "ArrowDown", altKey: true });
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: waiting.id });
    fireEvent.keyDown(window, { key: "ArrowUp", altKey: true });
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: c.id });
    expect(f.api.claimTask).not.toHaveBeenCalled();
    expect(f.api.sendTaskUserMessage).not.toHaveBeenCalled();
  });

  it("keeps every project's older conversations in Recent and pins locally without duplicating them", async () => {
    const records = Array.from({ length: 72 }, (_, index) => {
      const observedAt = new Date(Date.now() - index * 86_400_000).toISOString();
      return task("recent-" + index, {
        title: "Conversation " + index, status: index === 71 ? "succeeded" : "running",
        lastActivityAt: observedAt, agent: { ...task("fixture-owner").agent, lastHeartbeatAt: observedAt },
      });
    });
    const f = setupOverview(records);
    const firstProject = f.snapshot.projects[0]!;
    const all = { ...f.snapshot, totalProjectCount: 2, projects: [
      { ...firstProject, id: "alpha", name: "Alpha", taskCount: 36, tasks: records.slice(0, 36) },
      { ...firstProject, id: "beta", name: "Beta", taskCount: 36, tasks: records.slice(36) },
    ] };
    f.api.getTaskWorkspace.mockResolvedValue(all);
    queryClient.setQueryData(taskWorkspaceQueryKey(), all);
    setTaskCollapsed("recent-71", true);
    const view = renderFeature(<Sidebar route={{ id: "overview" }} rail={false}/>);
    const recent = screen.getByTestId("sidebar-recent");
    expect(within(recent).getAllByTestId("task-entry")).toHaveLength(72);
    expect(within(recent).getAllByTestId("task-entry").at(-1)?.dataset.taskId).toBe("recent-71");
    expect(screen.getAllByTestId("sidebar-project").map(row => row.dataset.projectId)).toEqual(["alpha", "beta"]);
    const menu = screen.getAllByTestId("sidebar-conversation-menu").find(row => row.dataset.conversationId === "recent-71")!;
    fireEvent.click(menu);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Pin" }));
    await waitFor(() => expect(within(screen.getByTestId("sidebar-pinned")).getByTestId("task-entry").dataset.taskId).toBe("recent-71"));
    expect(within(recent).getAllByTestId("task-entry")).toHaveLength(71);
    expect(within(screen.getByTestId("sidebar-live-tasks")).getAllByTestId("task-entry")).toHaveLength(72);
    expect(parseSidebarPreferences(localStorage.getItem(SIDEBAR_PREFERENCES_KEY)).pinnedTaskIds).toEqual(["recent-71"]);
    expect(readCollapsedTasks()["recent-71"]).toBe(true);
    view.unmount();
    renderFeature(<Sidebar route={{ id: "overview" }} rail={false}/>);
    expect(within(screen.getByTestId("sidebar-pinned")).getByTestId("task-entry").dataset.taskId).toBe("recent-71");
    fireEvent.click(within(screen.getByTestId("sidebar-pinned")).getByTestId("sidebar-conversation-menu"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Unpin" }));
    await waitFor(() => expect(screen.queryByTestId("sidebar-pinned")).toBeNull());
    expect(within(screen.getByTestId("sidebar-recent")).getAllByTestId("task-entry")).toHaveLength(72);
    expect(parseSidebarPreferences(localStorage.getItem(SIDEBAR_PREFERENCES_KEY)).pinnedTaskIds).toEqual([]);
    for (const operation of [f.api.claimTask, f.api.sendTaskUserMessage, f.api.chooseWorkspace, f.api.selectProjectWorkspace, f.api.invokeTool])
      expect(operation).not.toHaveBeenCalled();
  });

  it("expands a project and switches conversations in place while retaining its sidebar context", () => {
    const f = setupOverview([task("project-history", { status: "succeeded" })]);
    writeFeatureState("tasks:browser:filters", { search: "stale", projectId: "wrong-project", category: "research", lane: "history" });
    writeFeatureState("tasks:browser:organizing", true);
    writeFeatureState("tasks:browser:scroll", 400);
    intents.openOverview();
    const view = renderFeature(<Sidebar route={{ id: "overview" }} rail={false}/>);
    const group = within(screen.getByTestId("sidebar-projects")).getByRole("button", {name: "Projects"});
    expect(group.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(group);
    const disclosure = screen.getByTestId("sidebar-project");
    fireEvent.click(disclosure);
    expect(readRoute()).toEqual({ id: "overview" });
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    const projectTask = within(screen.getByTestId("sidebar-projects")).getByTestId("task-entry");
    fireEvent.click(projectTask);
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: "project-history" });
    view.rerender(<Sidebar route={readRoute()} rail={false}/>);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByTestId("sidebar-all-conversations")).toBeNull();
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: "project-history" });
    fireEvent.click(group);
    expect(group.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(group.getAttribute("aria-controls")!)?.hidden).toBe(true);
    expect(within(screen.getByTestId("sidebar-recent")).getByTestId("task-entry")).toBeTruthy();
    fireEvent.click(group);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: "project-history" });
    fireEvent.click(disclosure);
    expect(within(screen.getByTestId("sidebar-projects")).queryByTestId("task-entry")).toBeNull();
    expect(readFeatureState("tasks:browser:filters")).toEqual({ search: "stale", projectId: "wrong-project", category: "research", lane: "history" });
    expect(within(screen.getByTestId("sidebar-recent")).getByTestId("task-entry").dataset.taskId).toBe("project-history");
    for (const operation of [f.api.claimTask, f.api.sendTaskUserMessage, f.api.selectProjectWorkspace, f.api.invokeTool])
      expect(operation).not.toHaveBeenCalled();
  });

  it("selects from the narrow sidebar without opening the task browser", async () => {
    setupOverview([task("rail-task")]); intents.openOverview();
    renderFeature(<Sidebar route={{ id: "overview" }} rail/>);
    fireEvent.click(screen.getByTestId("nav-tasks"));
    const recent = await screen.findByTestId("sidebar-recent");
    expect(readRoute()).toEqual({ id: "overview" });
    fireEvent.click(within(recent).getByTestId("task-entry"));
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: "rail-task" });
  });

  it("reads only bounded local task IDs from persisted collapse preferences", () => {
    expect(parseCollapsedTasks('["task-a","task-a","task-b",42,"../outside"]')).toEqual({ "task-a": true, "task-b": true });
    expect(parseCollapsedTasks('{"status":"succeeded"}')).toEqual({});
    expect(parseCollapsedTasks("invalid")).toEqual({});
  });
});
