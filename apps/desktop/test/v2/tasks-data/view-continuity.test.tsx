// @vitest-environment jsdom
import "./environment.js";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { initializeTaskViewState, useBrowserFilters, useInspector, setInspectorOpen, showInspectorTab, setPlanSheet, usePlanSheet } from "../../../src/renderer/features/tasks/ui-state.js";
import { clearFeatureState } from "../../../src/renderer/state/feature-state.js";
import { intents, readRoute, takeTaskFocus } from "../../../src/renderer/state/router.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { QueryWrapper, setupTaskApi, writeCalls } from "./harness.js";

afterEach(() => { cleanup(); queryClient.clear(); clearFeatureState("tasks:browser:filters"); window.localStorage.removeItem("sovereign.ui.task-inspector.v2"); initializeTaskViewState(); });
describe("task view continuity uses actual router and feature state", () => {
  it("opens an exact task without clearing browser filters and restores them after the browser remounts", () => {
    const f = setupTaskApi(); clearFeatureState("tasks:browser:filters");
    const first = renderHook(() => useBrowserFilters(), { wrapper: QueryWrapper });
    act(() => first.result.current[1]({ search: "retained phrase", lane: "history", projectId: "selected-project", category: "testing" }));
    act(() => intents.openTask("outside-filter-exact", { focus: "conversation" }));
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: "outside-filter-exact" });
    expect(takeTaskFocus("outside-filter-exact")).toBe("conversation");
    first.unmount();
    act(() => intents.openTasksBrowser());
    const returned = renderHook(() => useBrowserFilters(), { wrapper: QueryWrapper });
    expect(returned.result.current[0]).toEqual({ search: "retained phrase", lane: "history", projectId: "selected-project", category: "testing" });
    expect(writeCalls(f.api)).toBe(0);
  });
  it("retains an inspector selection across closing and reopening, while plan-sheet presentation performs no task writes", () => {
    const f = setupTaskApi();
    const view = renderHook(() => ({ inspector: useInspector("view-a"), sheet: usePlanSheet("view-a"), other: useInspector("view-b"), otherSheet: usePlanSheet("view-b") }), { wrapper: QueryWrapper });
    act(() => { showInspectorTab("view-a", "coordination"); setInspectorOpen("view-a", false); });
    expect(view.result.current.inspector).toEqual({ open: false, tab: "coordination" });
    act(() => { setInspectorOpen("view-a", true); setPlanSheet("view-a", true); });
    expect(view.result.current.inspector).toEqual({ open: true, tab: "coordination" });
    expect(view.result.current.sheet).toBe(true);
    expect(view.result.current.other).toEqual({ open: false, tab: "plan" });
    expect(view.result.current.otherSheet).toBe(false);
    act(() => { setPlanSheet("view-a", false); setInspectorOpen("view-a", false); });
    expect(writeCalls(f.api)).toBe(0);
    expect(f.api.getTaskDetail).not.toHaveBeenCalled();
    expect(f.api.getTaskWorkspace).not.toHaveBeenCalled();
  });
});
