import { createStore, useStore } from "../../state/store.js";

interface TaskComparison {
  readonly taskIds: readonly [string, string];
  readonly activeTaskId: string;
}

/** Workbench view state only. It never opens a native window or changes a task's owner. */
const comparison = createStore<TaskComparison | null>(null);
const requestedTask = createStore<string | null>(null);
export function useTaskComparison(): TaskComparison | null { return useStore(comparison); }
export function useComparisonRequest(): string | null { return useStore(requestedTask); }
export function requestTaskComparison(taskId: string | null): void { requestedTask.set(taskId); }
export function startTaskComparison(first: string, second: string): void {
  if (first === second) return;
  comparison.set({ taskIds: [first, second], activeTaskId: first });
  requestedTask.set(null);
}
export function closeTaskComparison(): void { comparison.set(null); requestedTask.set(null); }
export function selectComparisonTask(taskId: string): void {
  comparison.set(current => current !== null && current.taskIds.includes(taskId) && current.activeTaskId !== taskId
    ? { ...current, activeTaskId: taskId } : current);
}
export function reconcileTaskComparison(taskId: string): void {
  const current = comparison.get();
  if (current === null) return;
  if (current.taskIds.includes(taskId)) selectComparisonTask(taskId); else closeTaskComparison();
}
export function focusedTaskId(routeTaskId: string): string {
  const current = comparison.get();
  return current !== null && current.taskIds.includes(routeTaskId) ? current.activeTaskId : routeTaskId;
}
