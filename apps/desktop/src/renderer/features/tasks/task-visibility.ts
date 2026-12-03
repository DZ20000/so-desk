import { createStore, useStore } from "../../state/store.js";

/** Local list organization only. Task status, ownership, messages and acknowledgement stay on the host. */
export const COLLAPSED_TASKS_KEY = "sovereign.ui.task-collapsed.v1";
const MAX_SAVED_TASKS = 2_000;
const TASK_ID = /^[A-Za-z0-9:_-]{1,128}$/u;
export type CollapsedTasks = Readonly<Record<string, true>>;

export function parseCollapsedTasks(serialized: string | null): CollapsedTasks {
  try {
    const value: unknown = JSON.parse(serialized ?? "[]");
    if (!Array.isArray(value) || value.length > MAX_SAVED_TASKS) return {};
    return Object.fromEntries(value.filter((id): id is string =>
      typeof id === "string" && TASK_ID.test(id)).map((id) => [id, true as const]));
  } catch { return {}; }
}

function load(): CollapsedTasks {
  try { return parseCollapsedTasks(window.localStorage.getItem(COLLAPSED_TASKS_KEY)); }
  catch { return {}; }
}

const collapsedTasks = createStore<CollapsedTasks>(typeof window === "undefined" ? {} : load());
export function useCollapsedTasks(): CollapsedTasks { return useStore(collapsedTasks); }
export function readCollapsedTasks(): CollapsedTasks { return collapsedTasks.get(); }

/** Commit storage before changing the view so a failed save cannot look like a persistent choice. */
export function setTaskCollapsed(taskId: string, collapsed: boolean): void {
  if (!TASK_ID.test(taskId)) throw new Error("Task identity is invalid.");
  const current = collapsedTasks.get();
  if ((current[taskId] === true) === collapsed) return;
  const next = { ...current };
  if (collapsed) next[taskId] = true;
  else delete next[taskId];
  const ids = Object.keys(next);
  if (ids.length > MAX_SAVED_TASKS) throw new Error("The saved task list is full.");
  window.localStorage.setItem(COLLAPSED_TASKS_KEY, JSON.stringify(ids));
  collapsedTasks.set(next);
}
