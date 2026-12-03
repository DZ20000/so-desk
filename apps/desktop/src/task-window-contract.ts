export const TASK_WINDOW_CHANNEL = "sovereign:task-window";
export const TASK_WINDOW_CONTROL_CHANNEL = "sovereign:task-window-control";
export const TASK_WINDOW_WORKBENCH_CHANNEL = "sovereign:task-window-workbench";

export type DesktopWindowContext =
  | { readonly kind: "main" }
  | { readonly kind: "task"; readonly taskId: string };

export interface TaskWindowOpenOptions { readonly beside?: boolean }
export interface TaskWindowOpenResult {
  readonly taskId: string;
  readonly outcome: "opened" | "focused";
}

/** Native shell navigation only. Never starts a runtime, Task or model turn. */
export interface SovereignTaskWindowsApi {
  readContext(): Promise<DesktopWindowContext>;
  open(taskId: string, options?: TaskWindowOpenOptions): Promise<TaskWindowOpenResult>;
  showInWorkbench(taskId: string): Promise<void>;
  onWorkbenchTaskRequested(listener: (taskId: string) => void): () => void;
}

export type TaskWindowRequest =
  | { readonly action: "readContext" }
  | { readonly action: "open"; readonly taskId: string; readonly beside: boolean }
  | { readonly action: "showInWorkbench"; readonly taskId: string };

export function parseTaskWindowId(value: unknown): string {
  if (typeof value !== "string" || !/^[^\s\u0000-\u001f\u007f]{1,128}$/u.test(value)) {
    throw new Error("A valid Task identity is required.");
  }
  return value;
}

export function parseTaskWindowRequest(value: unknown): TaskWindowRequest {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Task window request is invalid.");
  const input = value as Record<string, unknown>;
  const keys = Object.keys(input);
  if (!keys.includes("action")) throw new Error("Task window request is invalid.");
  if (input.action === "readContext" && keys.length === 1) return { action: "readContext" };
  if (input.action === "open" && keys.length === 3 && keys.includes("taskId") &&
      keys.includes("beside") && typeof input.beside === "boolean") {
    return { action: "open", taskId: parseTaskWindowId(input.taskId), beside: input.beside };
  }
  if (input.action === "showInWorkbench" && keys.length === 2 && keys.includes("taskId")) {
    return { action: "showInWorkbench", taskId: parseTaskWindowId(input.taskId) };
  }
  throw new Error("Task window request is invalid.");
}
