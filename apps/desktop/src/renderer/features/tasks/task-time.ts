import type { DesktopTaskListItem } from "../../../shared.js";
import { taskBusinessUpdatedAt } from "../../task-board-model.js";

/** Browsing and inactivity are independent of the 24-hour/online activity grouping. */
export const TASK_BROWSE_RECENCY_MS = 72 * 60 * 60_000;
export const TASK_LONG_INACTIVE_MS = 7 * 24 * 60 * 60_000;
type TaskBusinessTime = Pick<DesktopTaskListItem, "lastActivityAt" | "updatedAt">;

export function taskInBrowseWindow(task: TaskBusinessTime, now = Date.now()): boolean {
  const at = taskBusinessUpdatedAt(task);
  return at !== null && now - Date.parse(at) <= TASK_BROWSE_RECENCY_MS;
}

export function taskIsLongInactive(task: TaskBusinessTime, now = Date.now()): boolean {
  const at = taskBusinessUpdatedAt(task);
  return at !== null && now - Date.parse(at) > TASK_LONG_INACTIVE_MS;
}
