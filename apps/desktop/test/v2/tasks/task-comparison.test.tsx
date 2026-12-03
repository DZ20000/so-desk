// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { I18nProvider } from "@lingui/react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TasksPage } from "../../../src/renderer/features/tasks/index.js";
import { Conversation } from "../../../src/renderer/features/tasks/Conversation.js";
import { TaskBandContext } from "../../../src/renderer/features/tasks/BandContext.js";
import { closeTaskComparison, startTaskComparison } from "../../../src/renderer/features/tasks/comparison-state.js";
import { initializeTaskViewState } from "../../../src/renderer/features/tasks/ui-state.js";
import { useShellShortcuts } from "../../../src/renderer/app/shell/shortcuts.js";
import { Sidebar } from "../../../src/renderer/app/shell/Sidebar.js";
import { initializeWindowContext } from "../../../src/renderer/platform/window-context.js";
import { activateLocale, i18n } from "../../../src/renderer/i18n/index.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { intents, useRoute } from "../../../src/renderer/state/router.js";
import { QueryWrapper, detail, message, page, setupTaskApi } from "../tasks-data/harness.js";

const observers = new Map<Element, Set<ResizeObserverCallback>>();
class LayoutObserver {
  readonly elements = new Set<Element>();
  constructor(readonly callback: ResizeObserverCallback) {}
  observe(element: Element) {
    this.elements.add(element);
    const list = observers.get(element) ?? new Set<ResizeObserverCallback>();
    list.add(this.callback); observers.set(element, list);
  }
  unobserve(element: Element) { observers.get(element)?.delete(this.callback); this.elements.delete(element); }
  disconnect() { for (const element of this.elements) this.unobserve(element); }
}
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", LayoutObserver);
  Element.prototype.scrollIntoView ??= function scrollIntoView() {};
  window.localStorage.removeItem("sovereign.ui.task-inspector.v2");
  initializeTaskViewState(); closeTaskComparison(); activateLocale("en");
});
afterEach(async () => {
  cleanup(); queryClient.clear(); closeTaskComparison(); observers.clear();
  Reflect.deleteProperty(window, "sovereignTaskWindows"); await initializeWindowContext();
  window.localStorage.removeItem("sovereign.ui.task-inspector.v2"); initializeTaskViewState();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});
function Providers({ children }: { readonly children: ReactNode }) {
  return <I18nProvider i18n={i18n}><QueryWrapper>{children}</QueryWrapper></I18nProvider>;
}
function Workbench({ mode = "full" }: { readonly mode?: "full" | "simple" }) {
  const route = useRoute(); useShellShortcuts();
  return route.id === "tasks" ? <>
    {mode === "full" ? <Sidebar route={route} rail={false}/> : null}
    {route.taskId === undefined ? null : <TaskBandContext taskId={route.taskId} mode={mode} />}
    <TasksPage route={route} active mode={mode} />
  </> : null;
}
function resize(element: Element, width: number) {
  const contentRect = { x: 0, y: 0, top: 0, left: 0, right: width, bottom: 700, width, height: 700, toJSON() {} };
  act(() => { for (const callback of observers.get(element) ?? []) callback([
    { target: element, contentRect, borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [] },
  ], {} as ResizeObserver); });
}
const pane = (id: string) => document.querySelector<HTMLElement>(`[data-testid="task-conversation"][data-task-id="${id}"]`)!;
const input = (id: string) => within(pane(id)).getByTestId("message-input") as HTMLTextAreaElement;
function planned(id: string) {
  const value = detail(id, [message(id, 1, "Report for " + id, { role: "assistant" })]);
  return { ...value, task: { ...value.task, title: "Task " + id, steps: [{ id: "step-" + id, title: "Step for " + id, status: "running" as const, updatedAt: value.task.updatedAt }] } };
}
async function setup(ids: readonly string[]) {
  const f = setupTaskApi();
  const workspace = page(ids);
  f.api.getTaskWorkspace.mockResolvedValue({ ...workspace, projects: workspace.projects.map(project => ({ ...project, tasks: project.tasks.map(task => ({ ...task, title: "Task " + task.id })) })) });
  f.api.getTaskDetail.mockImplementation(async id => planned(id));
  const open = vi.fn(async (taskId: string) => ({ taskId, outcome: "opened" }));
  Object.defineProperty(window, "sovereignTaskWindows", { configurable: true, value: { readContext: async () => ({ kind: "main" }), open } });
  await initializeWindowContext();
  act(() => intents.openTask(ids[0]!, { focus: "conversation" }));
  return { ...f, open };
}

describe("two conversations inside the workbench", () => {
  it("reviews named tasks without native windows, preserves both panes through narrow switching, and sends only the focused task's draft", async () => {
    const a = "compare-a", b = "compare-b";
    const f = await setup([a, b]);
    render(<Workbench />, { wrapper: Providers });
    await waitFor(() => expect(within(pane(a)).getAllByTestId("task-message")).toHaveLength(1));
    const aInput = input(a), aList = within(pane(a)).getByTestId("message-list").closest<HTMLElement>('[data-region="conversation"]')!;
    fireEvent.change(aInput, { target: { value: "Keep A draft" } }); aList.scrollTop = 73;
    const menu = within(screen.getByTestId("sidebar-recent")).getAllByTestId("sidebar-conversation-menu")
      .find(trigger => trigger.dataset.conversationId === a)!;
    fireEvent.click(menu);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Side by side" }));
    const dialog = await screen.findByTestId("task-compare-dialog");
    expect(within(dialog).getByTestId("task-compare-source").textContent).toContain(planned(a).task.title);
    fireEvent.click(within(dialog).getByTestId("task-compare-select"));
    fireEvent.click(await screen.findByRole("option", { name: new RegExp(b) }));
    expect(within(dialog).getByTestId("task-compare-target").textContent).toContain(b);
    fireEvent.click(within(dialog).getByTestId("task-compare-apply"));
    await waitFor(() => expect(pane(b)).not.toBeNull());
    expect(f.open).not.toHaveBeenCalled();
    expect(f.api.claimTask).not.toHaveBeenCalled();
    expect(f.api.sendTaskUserMessage).not.toHaveBeenCalled();
    const split = screen.getByTestId("task-conversations");
    resize(split, 1280); resize(pane(a), 640); resize(pane(b), 640);
    await waitFor(() => expect(within(pane(b)).getAllByTestId("task-message")).toHaveLength(1));
    const bInput = input(b), bList = within(pane(b)).getByTestId("message-list").closest<HTMLElement>('[data-region="conversation"]')!;
    fireEvent.change(bInput, { target: { value: "Send B draft" } }); bList.scrollTop = 39;
    act(() => bInput.focus());
    fireEvent.keyDown(bInput, { key: "Escape" });
    expect(document.activeElement).toBe(bList);
    fireEvent.keyDown(window, { key: "/" });
    expect(document.activeElement).toBe(bInput);
    fireEvent.keyDown(window, { key: "b", ctrlKey: true, altKey: true });
    expect(within(pane(b)).getByTestId("task-inspector")).toBeTruthy();
    expect(within(pane(a)).queryByTestId("task-inspector")).toBeNull();
    fireEvent.keyDown(within(pane(b)).getByTestId("task-inspector"), { key: "Escape" });
    expect(document.activeElement).toBe(bInput);
    resize(split, 620);
    fireEvent.click(screen.getByTestId("task-compare-tab-0"));
    expect(pane(b).closest("[hidden]")).not.toBeNull();
    expect(input(a)).toBe(aInput); expect(aInput.value).toBe("Keep A draft"); expect(aList.scrollTop).toBe(73);
    fireEvent.click(screen.getByTestId("task-compare-tab-1"));
    expect(pane(a).closest("[hidden]")).not.toBeNull();
    expect(input(b)).toBe(bInput); expect(bInput.value).toBe("Send B draft"); expect(bList.scrollTop).toBe(39);
    act(() => intents.openTask(a, { focus: "composer" }));
    await waitFor(() => expect(pane(a).closest("[hidden]")).toBeNull());
    expect(document.activeElement).toBe(aInput);
    expect(input(a)).toBe(aInput);
    fireEvent.click(screen.getByTestId("task-compare-tab-1"));
    const saved = detail(b, [message(b, 1, "Report for " + b, { role: "assistant" }), message(b, 2, "Send B draft")]);
    f.api.sendTaskUserMessage.mockResolvedValue(saved); f.api.getTaskDetail.mockImplementation(async id => id === b ? saved : planned(id));
    fireEvent.click(within(pane(b)).getByTestId("message-send"));
    await waitFor(() => expect(bInput.value).toBe(""));
    expect(f.api.sendTaskUserMessage).toHaveBeenCalledExactlyOnceWith(b, "Send B draft");
    expect(aInput.value).toBe("Keep A draft");
    expect(f.api.acknowledgeTaskMessage).not.toHaveBeenCalled();
    expect(f.api.invokeTool).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("task-compare-close"));
    await waitFor(() => expect(screen.getAllByTestId("task-conversation")).toHaveLength(1));
    expect(input(b)).toBe(bInput);
  });

  it("closes a step preview when its retained conversation becomes inactive", async () => {
    const id = "inactive-step-preview"; await setup([id]);
    const view = (active: boolean) => <div hidden={!active} inert={!active}>
      <Conversation key={id} taskId={id} active={active} mode="full" />
    </div>;
    const rendered = render(view(true), { wrapper: Providers });
    await waitFor(() => expect(within(pane(id)).getAllByTestId("task-message")).toHaveLength(1));
    const conversation = pane(id);
    act(() => within(conversation).getByTestId("task-step-preview-trigger").focus());
    const preview = await screen.findByTestId("task-step-preview");
    expect(preview.closest("[hidden], [inert]")).toBeNull();

    rendered.rerender(view(false));

    expect(pane(id)).toBe(conversation);
    expect(conversation.closest("[hidden][inert]")).not.toBeNull();
    expect(screen.queryByTestId("task-step-preview")).toBeNull();
  });

  it("retains the measured plan layout while hidden and updates it on the next visible resize", async () => {
    const id = "hidden-plan-layout"; await setup([id]);
    const view = (active: boolean) => <div hidden={!active} inert={!active}>
      <Conversation key={id} taskId={id} active={active} mode="full" />
    </div>;
    const rendered = render(view(true), { wrapper: Providers });
    await waitFor(() => expect(within(pane(id)).getAllByTestId("task-message")).toHaveLength(1));
    const conversation = pane(id), editor = input(id);
    fireEvent.change(editor, { target: { value: "Draft retained while hidden" } });
    resize(conversation, 1120);
    fireEvent.click(within(conversation).getByTestId("task-step-preview-trigger"));
    const sidebar = within(conversation).getByTestId("task-inspector");
    expect(sidebar.dataset.placement).toBe("sidebar");

    rendered.rerender(view(false));
    expect(conversation.closest("[hidden][inert]")).not.toBeNull();
    resize(conversation, 0);
    rendered.rerender(view(true));

    expect(pane(id)).toBe(conversation);
    expect(conversation.closest("[hidden], [inert]")).toBeNull();
    expect(within(conversation).getByTestId("task-inspector")).toBe(sidebar);
    expect(sidebar.dataset.placement).toBe("sidebar");
    expect(input(id)).toBe(editor); expect(editor.value).toBe("Draft retained while hidden");

    resize(conversation, 620);
    expect(within(conversation).getByTestId("task-inspector").dataset.placement).toBe("docked");
    expect(input(id)).toBe(editor); expect(editor.value).toBe("Draft retained while hidden");
  });

  it("places steps beside a wide conversation and above its composer when narrow, retaining the input", async () => {
    const id = "plan-layout"; await setup([id]);
    render(<Conversation taskId={id} active mode="full" />, { wrapper: Providers });
    await waitFor(() => expect(within(pane(id)).getAllByTestId("task-message")).toHaveLength(1));
    const editor = input(id); fireEvent.change(editor, { target: { value: "Unchanged through layout" } });
    resize(pane(id), 1120);
    fireEvent.click(within(pane(id)).getByTestId("task-step-preview-trigger"));
    const sidebar = within(pane(id)).getByTestId("task-inspector");
    expect(sidebar.dataset.placement).toBe("sidebar");
    expect(sidebar.parentElement?.classList.contains("tasks-conversation-body")).toBe(true);
    expect(sidebar.closest(".tasks-stream-host")).toBeNull();
    act(() => editor.focus());
    resize(pane(id), 620);
    const dock = within(pane(id)).getByTestId("task-inspector");
    expect(dock.dataset.placement).toBe("docked");
    expect(dock.closest(".tasks-thread-footer")).not.toBeNull();
    expect(dock.closest(".tasks-stream-host")).toBeNull();
    expect(input(id)).toBe(editor); expect(editor.value).toBe("Unchanged through layout");
    expect(document.activeElement).toBe(editor);
  });

  it("keeps Companion plan labels and close focus separate for both tasks", async () => {
    const a = "companion-a", b = "companion-b"; await setup([a, b]);
    act(() => startTaskComparison(a, b));
    render(<Workbench mode="simple" />, { wrapper: Providers });
    await waitFor(() => expect(input(a)).toBeTruthy());
    const aTrigger = await within(pane(a)).findByTestId("task-plan-open");
    fireEvent.click(aTrigger);
    const aPlan = within(pane(a)).getByTestId("task-inspector");
    fireEvent.click(screen.getByTestId("task-compare-tab-1"));
    await waitFor(() => expect(input(b)).toBeTruthy());
    const bTrigger = await within(pane(b)).findByTestId("task-plan-open");
    fireEvent.click(bTrigger);
    const bPlan = within(pane(b)).getByTestId("task-inspector");
    expect(aPlan.getAttribute("aria-labelledby")).not.toBe(bPlan.getAttribute("aria-labelledby"));
    for (const plan of [aPlan, bPlan]) expect(plan.contains(document.getElementById(plan.getAttribute("aria-labelledby")!))).toBe(true);
    const ids = [...document.querySelectorAll("[id]")].map(element => element.id);
    expect(new Set(ids).size).toBe(ids.length);
    fireEvent.keyDown(bPlan, { key: "Escape" });
    expect(document.activeElement).toBe(bTrigger);
    expect(within(pane(a)).getByTestId("task-inspector")).toBe(aPlan);
    expect(within(pane(b)).queryByTestId("task-inspector")).toBeNull();
  });
});
