// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopWindowContext, SovereignTaskWindowsApi } from "../../../src/task-window-contract.js";
import { initializeWindowContext, readWindowContext, windowViewStorageKey } from "../../../src/renderer/platform/window-context.js";
import { readRoute, startRouter, intents, startWorkbenchTaskRouting } from "../../../src/renderer/state/router.js";
import { applyStartupUiSettings, setExperienceMode, UI_SETTINGS_KEY } from "../../../src/renderer/state/ui-settings.js";
import { initializeTaskViewState, setInspectorOpen } from "../../../src/renderer/features/tasks/ui-state.js";
import { TaskWindowActions, TaskWindowReturn } from "../../../src/renderer/features/tasks/TaskWindowActions.js";
import { clearFeatureQueries, renderFeature } from "../settings/component-harness.js";
import { setupOverview, task } from "../overview/fixtures.js";

function install(context: DesktopWindowContext) {
  let reveal: ((taskId: string) => void) | null = null;
  const stop = vi.fn();
  const api = {
    readContext: vi.fn(async () => context),
    open: vi.fn(async (taskId: string) => ({ taskId, outcome: "opened" as const })),
    showInWorkbench: vi.fn(async () => undefined),
    onWorkbenchTaskRequested: vi.fn((listener: (taskId: string) => void) => { reveal = listener; return stop; }),
  } satisfies SovereignTaskWindowsApi;
  Object.defineProperty(window, "sovereignTaskWindows", { configurable: true, value: api });
  return { api, stop, reveal(taskId: string) { reveal?.(taskId); } };
}
afterEach(async () => {
  cleanup(); clearFeatureQueries();
  Reflect.deleteProperty(window, "sovereignTaskWindows");
  await initializeWindowContext();
  window.localStorage.clear();
  initializeTaskViewState();
});

describe("Native-bound task window UI", () => {
  it("uses the native Task even when a URL or renderer handoff requests another page", async () => {
    setupOverview([task("native-task")]);
    const { api } = install({ kind: "task", taskId: "native-task" });
    window.localStorage.setItem("sovereign.ui.last-view.v1", "settings");
    window.localStorage.setItem(UI_SETTINGS_KEY, "keep-main-preference");
    await initializeWindowContext();
    startRouter({ view: "settings", settingsTab: "security", scrollTop: 0 } as Parameters<typeof startRouter>[0]);
    await applyStartupUiSettings();
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: "native-task" });
    expect(document.documentElement.dataset.uiMode).toBe("simple");
    intents.openTask("another-task");
    expect(api.showInWorkbench).toHaveBeenCalledExactlyOnceWith("native-task");
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: "native-task" });
    await expect(setExperienceMode("full")).rejects.toThrow("independent layout");
    expect(window.localStorage.getItem(UI_SETTINGS_KEY)).toBe("keep-main-preference");
    expect(window.localStorage.getItem("sovereign.ui.last-view.v1")).toBe("settings");
  });

  it("stores child inspector choices separately from the workbench and other tasks", async () => {
    setupOverview([]);
    const key = "sovereign.ui.task-inspector.v2";
    window.localStorage.setItem(key, JSON.stringify({ selected: { open: false, tab: "runs" } }));
    install({ kind: "task", taskId: "task-a" });
    await initializeWindowContext(); initializeTaskViewState();
    setInspectorOpen("task-a", true);
    expect(JSON.parse(window.localStorage.getItem(key)!)).toEqual({ selected: { open: false, tab: "runs" } });
    expect(JSON.parse(window.localStorage.getItem(windowViewStorageKey(key))!)).toEqual({ "task-a": { open: true, tab: "plan" } });
    install({ kind: "task", taskId: "task-b" });
    await initializeWindowContext(); initializeTaskViewState();
    expect(window.localStorage.getItem(windowViewStorageKey(key))).toBeNull();
  });

  it("opens only the requested independent Task window and does not send or claim work", async () => {
    const runtime = setupOverview([task("selected")]);
    const { api } = install({ kind: "main" });
    await initializeWindowContext();
    renderFeature(<TaskWindowActions taskId="selected" />);
    fireEvent.click(screen.getByTestId("task-open-window"));
    await waitFor(() => expect(api.open).toHaveBeenCalledExactlyOnceWith("selected", { beside: false }));
    expect(runtime.api.claimTask).not.toHaveBeenCalled();
    expect(runtime.api.sendTaskUserMessage).not.toHaveBeenCalled();
    expect(runtime.api.invokeTool).not.toHaveBeenCalled();
  });

  it("reveals a child in the main renderer without changing the child's route", async () => {
    setupOverview([task("child")]);
    const child = install({ kind: "task", taskId: "child" });
    await initializeWindowContext(); startRouter(null);
    const view = renderFeature(<TaskWindowReturn taskId="child" />);
    fireEvent.click(screen.getByTestId("task-window-workbench"));
    await waitFor(() => expect(child.api.showInWorkbench).toHaveBeenCalledExactlyOnceWith("child"));
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: "child" });
    expect(startWorkbenchTaskRouting()).toBeTypeOf("function");
    expect(child.api.onWorkbenchTaskRequested).not.toHaveBeenCalled();
    view.unmount();
    const main = install({ kind: "main" });
    await initializeWindowContext(); startRouter(null);
    const stop = startWorkbenchTaskRouting();
    act(() => main.reveal("child"));
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: "child" });
    stop(); expect(main.stop).toHaveBeenCalledOnce();
  });

  it("does not silently treat a failed native identity lookup as the workbench", async () => {
    const { api } = install({ kind: "main" });
    api.readContext.mockRejectedValueOnce(new Error("Native context unavailable"));
    await expect(initializeWindowContext()).rejects.toThrow("Native context unavailable");
    expect(readWindowContext()).toEqual({ kind: "main" });
  });
});
