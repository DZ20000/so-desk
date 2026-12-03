import { parseTaskWindowId, type DesktopWindowContext, type SovereignTaskWindowsApi } from "../../task-window-contract.js";

let context: DesktopWindowContext = Object.freeze({ kind: "main" });

export function taskWindows(): SovereignTaskWindowsApi | null {
  return (window as Partial<Window>).sovereignTaskWindows ?? null;
}

/** Native registration is the only source of window identity; URLs never supply a Task. */
export async function initializeWindowContext(): Promise<DesktopWindowContext> {
  const bridge = taskWindows();
  if (bridge === null) return context = Object.freeze({ kind: "main" });
  const value = await bridge.readContext();
  if (value === null || typeof value !== "object") throw new Error("The native window context is invalid.");
  if (value.kind === "main" && Object.keys(value).length === 1) return context = Object.freeze({ kind: "main" });
  if (value.kind === "task" && Object.keys(value).length === 2) {
    return context = Object.freeze({ kind: "task", taskId: parseTaskWindowId(value.taskId) });
  }
  throw new Error("The native window context is invalid.");
}

export function readWindowContext(): DesktopWindowContext { return context; }
export function isTaskWindow(): boolean { return context.kind === "task"; }

/** View preferences belong to a window. Product theme and language remain shared preferences. */
export function windowViewStorageKey(base: string): string {
  return context.kind === "task" ? base + ":task:" + encodeURIComponent(context.taskId) : base;
}
