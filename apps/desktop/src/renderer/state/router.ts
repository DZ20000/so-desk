import type { DesktopRendererHandoff } from "../../shared.js";
import { defineMessages } from "../i18n/index.js";
import { readWindowContext, taskWindows } from "../platform/window-context.js";
import { notify } from "./notify.js";
import { createStore, useStore } from "./store.js";
import { readUiSettings, setExperienceMode } from "./ui-settings.js";

export type SettingsSection = "appearance" | "security" | "diagnostics";
export type ToolRouteId = "terminal" | "python" | "browser" | "computer" | "workflows";
export type Route =
  | { readonly id: "overview" }
  | { readonly id: "tasks"; readonly view: "tasks" | "runs"; readonly taskId?: string; readonly runId?: string }
  | { readonly id: "approvals"; readonly tab: "approvals" | "audit" }
  | { readonly id: "settings"; readonly section: SettingsSection; readonly workspaceId: string | null }
  | { readonly id: "terminal"; readonly sessionId?: string }
  | { readonly id: "python" } | { readonly id: "browser" } | { readonly id: "computer" } | { readonly id: "workflows" };
export type RouteId = Route["id"];
export type ConnectionPanel = "chatgpt" | "gemini" | "host";

const messages = defineMessages({
  "navigation.workbench.failed": { en: "The workbench could not be opened. This conversation is kept.", "zh-CN": "未能打开工作台，当前对话仍保留。" },
  "navigation.full.failed": {
    en: "The page opened, but the window could not switch to the workbench. Try switching modes again.",
    "zh-CN": "页面已打开，但窗口未能切换到工作台。请重新尝试切换模式。",
  },
});

const LAST_VIEW_KEY = "sovereign.ui.last-view.v1";
const LAST_SETTINGS_TAB_KEY = "sovereign.ui.last-settings-tab.v1";
const COMPANION_ROUTES: ReadonlySet<RouteId> = new Set(["overview", "tasks"]);

const ROUTE_IDS: ReadonlySet<string> = new Set(["overview", "tasks", "approvals", "settings", "terminal", "python", "browser", "computer", "workflows"]);
/** Legacy identifiers ("agent", "runs") migrate to their current destinations, as before. */
function normalizeViewId(value: string): RouteId | null {
  if (value === "agent") return "overview";
  if (value === "runs") return "tasks";
  return ROUTE_IDS.has(value) ? (value as RouteId) : null;
}

function resolveInitialView(input: { lastView: string | null; startupView: string; experienceMode: string; isReload: boolean }): RouteId {
  if (input.experienceMode === "simple") return "overview";
  const last = input.lastView === null ? null : normalizeViewId(input.lastView);
  if (last !== null && (input.isReload || input.startupView === "last")) return last;
  return input.startupView === "last" ? "overview" : (normalizeViewId(input.startupView) ?? "overview");
}

function settingsSection(value: unknown): SettingsSection {
  return value === "security" || value === "diagnostics" ? value : "appearance";
}

function routeForView(view: string, settingsTab: unknown): Route {
  const id = normalizeViewId(view) ?? "overview";
  switch (id) {
    case "tasks": return { id, view: "tasks" };
    case "approvals": return { id, tab: "approvals" };
    case "settings": return { id, section: settingsSection(settingsTab), workspaceId: null };
    default: return { id } as Route;
  }
}

function initialRoute(handoff: DesktopRendererHandoff | null): Route {
  if (handoff !== null && handoff.view !== null) return routeForView(handoff.view, handoff.settingsTab);
  let lastView: string | null = null;
  let lastTab: string | null = null;
  try { lastView = window.localStorage.getItem(LAST_VIEW_KEY); lastTab = window.localStorage.getItem(LAST_SETTINGS_TAB_KEY); } catch { /* best effort */ }
  const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  const settings = readUiSettings().saved;
  const view = resolveInitialView({
    lastView,
    startupView: settings.startupView,
    experienceMode: settings.experienceMode,
    isReload: navigation?.type === "reload",
  });
  return routeForView(view, lastTab);
}

const route = createStore<Route>({ id: "overview" });
const connectionPanel = createStore<ConnectionPanel | null>(null);
const currentConversation = createStore<string | null>(null);
const taskFocus = createStore<{ readonly taskId: string; readonly focus: "conversation" | "composer" } | null>(null);

export function startRouter(handoff: DesktopRendererHandoff | null): void {
  const context = readWindowContext();
  if (context.kind === "task") {
    currentConversation.set(context.taskId);
    taskFocus.set({ taskId: context.taskId, focus: "conversation" });
    route.set({ id: "tasks", view: "tasks", taskId: context.taskId });
    return;
  }
  route.set(initialRoute(handoff));
}

export function useRoute(): Route { return useStore(route); }
export function readRoute(): Route { return route.get(); }
/** A view anchor survives list refreshes and visits to other pages. */
export function useCurrentConversation(): string | null { return useStore(currentConversation); }

/** Navigation only changes the visible surface; it never starts work or changes the execution workspace. */
export function navigate(next: Route): void {
  const context = readWindowContext();
  if (context.kind === "task") {
    if (next.id !== "tasks" || next.view !== "tasks" || next.taskId !== context.taskId || next.runId !== undefined) {
      void taskWindows()?.showInWorkbench(context.taskId)
        .catch(() => notify({ tone: "error", message: messages.t("navigation.workbench.failed") }));
    }
    return;
  }
  if (next.id === "tasks" && next.taskId !== undefined) currentConversation.set(next.taskId);
  if (!COMPANION_ROUTES.has(next.id) && readUiSettings().saved.experienceMode === "simple") {
    // Keep the requested page and its drafts reachable if native resizing fails.
    void setExperienceMode("full").catch(() => {
      notify({ tone: "error", message: messages.t("navigation.full.failed") });
    });
  }
  if (JSON.stringify(next) === JSON.stringify(route.get())) return;
  route.set(next);
  try {
    window.localStorage.setItem(LAST_VIEW_KEY, next.id);
    if (next.id === "settings") window.localStorage.setItem(LAST_SETTINGS_TAB_KEY, next.section);
  } catch { /* best effort */ }
}

export const intents = {
  openOverview(): void { navigate({ id: "overview" }); },
  openTask(taskId: string, options: { focus?: "conversation" | "composer" | undefined } = {}): void {
    taskFocus.set({ taskId, focus: options.focus ?? "conversation" });
    navigate({ id: "tasks", view: "tasks", taskId });
  },
  openTasksBrowser(): void { navigate({ id: "tasks", view: "tasks" }); },
  openRuns(): void { navigate({ id: "tasks", view: "runs" }); },
  openRun(runId: string): void { navigate({ id: "tasks", view: "runs", runId }); },
  openApprovals(tab: "approvals" | "audit" = "approvals"): void { navigate({ id: "approvals", tab }); },
  openSettings(section: SettingsSection = "appearance", workspaceId: string | null = null): void {
    navigate({ id: "settings", section, workspaceId });
  },
  openTool(id: ToolRouteId): void { navigate({ id } as Route); },
  openConnection(panel: ConnectionPanel): void { connectionPanel.set(panel); },
  closeConnection(): void { connectionPanel.set(null); },
};

/** Only the main renderer handles a native request to reveal a child's Task. */
export function startWorkbenchTaskRouting(): () => void {
  if (readWindowContext().kind !== "main") return () => undefined;
  return taskWindows()?.onWorkbenchTaskRequested(taskId => {
    intents.openTask(taskId);
    if (readUiSettings().saved.experienceMode === "simple") {
      void setExperienceMode("full").catch(() => notify({ tone: "error", message: messages.t("navigation.full.failed") }));
    }
  }) ?? (() => undefined);
}

export function useConnectionPanel(): ConnectionPanel | null { return useStore(connectionPanel); }

/** Explicit task selection also notifies a kept-mounted pane when the route itself is unchanged. */
export function useTaskFocusRequest() { return useStore(taskFocus); }

/** The thread consumes this once to place focus where the entry point promised. */
export function takeTaskFocus(taskId: string): "conversation" | "composer" | null {
  const pending = taskFocus.get();
  if (pending === null || pending.taskId !== taskId) return null;
  taskFocus.set(null);
  return pending.focus;
}
