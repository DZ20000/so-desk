import { windowViewStorageKey } from "../../platform/window-context.js";
import type { TaskBoardLane } from "../../task-board-model.js";
import { useFeatureState, writeFeatureState } from "../../state/feature-state.js";
import { createStore, useStore } from "../../state/store.js";

export type InspectorTab = "plan" | "runs" | "coordination" | "details";
const INSPECTOR_TABS: readonly InspectorTab[] = ["plan", "runs", "coordination", "details"];
interface InspectorState { readonly open: boolean; readonly tab: InspectorTab }

/** Inspector choices belong to a task and a native window, never to the neighbouring pane. */
const INSPECTOR_KEY = "sovereign.ui.task-inspector.v2";
const DEFAULT_INSPECTOR: InspectorState = { open: false, tab: "plan" };

function loadInspectors(): Readonly<Record<string, InspectorState>> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(windowViewStorageKey(INSPECTOR_KEY)) ?? "null");
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).flatMap(([taskId, item]) => {
        if (item === null || typeof item !== "object") return [];
        const record = item as Record<string, unknown>;
        const tab = INSPECTOR_TABS.find(candidate => candidate === record.tab) ?? "plan";
        return [[taskId, { open: record.open === true, tab }]];
      }));
    }
  } catch { /* defaults */ }
  return {};
}

const inspectors = createStore<Readonly<Record<string, InspectorState>>>(typeof window === "undefined" ? {} : loadInspectors());

function saveInspector(taskId: string, next: InspectorState): void {
  inspectors.set(current => ({ ...current, [taskId]: next }));
  try { window.localStorage.setItem(windowViewStorageKey(INSPECTOR_KEY), JSON.stringify(inspectors.get())); } catch { /* best effort */ }
}

/** Called after the native window identity is known, before the first render. */
export function initializeTaskViewState(): void { inspectors.set(loadInspectors()); planSheets.set({}); }

export function useInspector(taskId: string): InspectorState { return useStore(inspectors)[taskId] ?? DEFAULT_INSPECTOR; }
export function setInspectorOpen(taskId: string, open: boolean): void { saveInspector(taskId, { ...(inspectors.get()[taskId] ?? DEFAULT_INSPECTOR), open }); }
export function toggleInspector(taskId: string): void { setInspectorOpen(taskId, !(inspectors.get()[taskId] ?? DEFAULT_INSPECTOR).open); }
export function showInspectorTab(taskId: string, tab: InspectorTab): void { saveInspector(taskId, { open: true, tab }); }
export function setInspectorTab(taskId: string, tab: InspectorTab): void { saveInspector(taskId, { ...(inspectors.get()[taskId] ?? DEFAULT_INSPECTOR), tab }); }

/** Companion plans are docked above the composer; each task remembers its own expansion. */
const planSheets = createStore<Readonly<Record<string, boolean>>>({});
export function usePlanSheet(taskId: string): boolean { return useStore(planSheets)[taskId] === true; }
export function setPlanSheet(taskId: string, open: boolean): void { planSheets.set(current => ({ ...current, [taskId]: open })); }

/**
 * A run whose output is expanded over this task's message stream. View state only: expanding or
 * collapsing never starts, re-runs or cancels the run.
 */
const expandedRuns = createStore<Readonly<Record<string, string>>>({});
export function useExpandedRun(taskId: string): string | null { return useStore(expandedRuns)[taskId] ?? null; }
export function expandRun(taskId: string, runId: string): void { expandedRuns.set((current) => ({ ...current, [taskId]: runId })); }
export function collapseRun(taskId: string): void {
  expandedRuns.set((current) => (current[taskId] === undefined ? current : Object.fromEntries(Object.entries(current).filter(([id]) => id !== taskId))));
}

export const TASK_SEARCH_MAX_LENGTH = 256;
export type LaneFilter = TaskBoardLane | "recent" | "collapsed";
export const LANES: readonly LaneFilter[] = ["recent", "all", "current", "attention", "unfinished", "history", "activity", "collapsed"];
export interface BrowserFilters {
  readonly search: string;
  readonly lane: LaneFilter;
  readonly projectId: string;
  readonly category: string;
}
export const DEFAULT_BROWSER_FILTERS: BrowserFilters = { search: "", lane: "recent", projectId: "all", category: "all" };
const FILTERS_KEY = "tasks:browser:filters";

/** Filters and the list scroll position survive opening a task and coming back. */
export function useBrowserFilters(): [BrowserFilters, (patch: Partial<BrowserFilters>) => void] {
  const [filters, setFilters] = useFeatureState<BrowserFilters>(FILTERS_KEY, DEFAULT_BROWSER_FILTERS);
  return [filters, (patch) => setFilters((previous) => ({
    ...previous, ...patch,
    search: (patch.search ?? previous.search).slice(0, TASK_SEARCH_MAX_LENGTH),
  }))];
}

/** A labelled group shortcut starts a clear filter; ordinary navigation preserves the prior view. */
export function setBrowserLane(lane: LaneFilter, projectId = "all"): void {
  writeFeatureState(FILTERS_KEY, { ...DEFAULT_BROWSER_FILTERS, lane, projectId });
  writeFeatureState(ORGANIZING_KEY, false);
  writeFeatureState("tasks:browser:scroll", 0);
}

const ORGANIZING_KEY = "tasks:browser:organizing";
export function useTaskOrganization(): [boolean, (next: boolean) => void] {
  return useFeatureState(ORGANIZING_KEY, false);
}
export function startTaskOrganization(): void {
  setBrowserLane("all");
  writeFeatureState(ORGANIZING_KEY, true);
}
