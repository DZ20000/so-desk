import { createStore, useStore } from "../../state/store.js";

/** Navigation choices are local to this installation; they never change a task or its owner. */
export const SIDEBAR_PREFERENCES_KEY = "sovereign.ui.sidebar.v1";
export const DEFAULT_SIDEBAR_WIDTH = 248;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 400;
export const SIDEBAR_CONTENT_RESERVE = 760;
const MAX_PINS = 2_000;
const TASK_ID = /^[A-Za-z0-9:_-]{1,128}$/u;
export interface SidebarPreferences { readonly width: number; readonly pinnedTaskIds: readonly string[] }
const defaults: SidebarPreferences = { width: DEFAULT_SIDEBAR_WIDTH, pinnedTaskIds: [] };

export function sidebarWidthMaximum(viewportWidth: number): number {
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, viewportWidth - SIDEBAR_CONTENT_RESERVE));
}
export function clampSidebarWidth(width: number, viewportWidth: number): number {
  return Math.round(Math.min(sidebarWidthMaximum(viewportWidth), Math.max(MIN_SIDEBAR_WIDTH, width)));
}
export function parseSidebarPreferences(serialized: string | null): SidebarPreferences {
  try {
    const value: unknown = JSON.parse(serialized ?? "null");
    if (value === null || typeof value !== "object" || Array.isArray(value)) return defaults;
    const record = value as Record<string, unknown>;
    const width = typeof record.width === "number" && Number.isFinite(record.width)
      ? Math.round(Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, record.width))) : DEFAULT_SIDEBAR_WIDTH;
    const ids = Array.isArray(record.pinnedTaskIds) && record.pinnedTaskIds.length <= MAX_PINS
      ? record.pinnedTaskIds.filter((id): id is string => typeof id === "string" && TASK_ID.test(id)) : [];
    return { width, pinnedTaskIds: [...new Set(ids)] };
  } catch { return defaults; }
}
function load(): SidebarPreferences {
  try { return parseSidebarPreferences(window.localStorage.getItem(SIDEBAR_PREFERENCES_KEY)); }
  catch { return defaults; }
}
const preferences = createStore(typeof window === "undefined" ? defaults : load());
export function useSidebarPreferences(): SidebarPreferences { return useStore(preferences); }
export function readSidebarPreferences(): SidebarPreferences { return preferences.get(); }

function save(next: SidebarPreferences): void {
  window.localStorage.setItem(SIDEBAR_PREFERENCES_KEY, JSON.stringify(next));
  preferences.set(next);
}
export function setSidebarWidth(width: number): void {
  if (!Number.isFinite(width)) throw new Error("Sidebar width is invalid.");
  const current = preferences.get();
  const next = Math.round(Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width)));
  if (current.width !== next) save({ ...current, width: next });
}
export function setTaskPinned(taskId: string, pinned: boolean): void {
  if (!TASK_ID.test(taskId)) throw new Error("Task identity is invalid.");
  const current = preferences.get();
  if (current.pinnedTaskIds.includes(taskId) === pinned) return;
  const ids = pinned ? [taskId, ...current.pinnedTaskIds] : current.pinnedTaskIds.filter(id => id !== taskId);
  if (ids.length > MAX_PINS) throw new Error("The pinned conversation list is full.");
  save({ ...current, pinnedTaskIds: ids });
}
