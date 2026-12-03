import { invoke } from "@tauri-apps/api/core";
import type { Event as TauriEvent } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { SovereignTaskWindowsApi } from "../../desktop/src/task-window-contract.js";
import { parseTaskWindowId } from "../../desktop/src/task-window-contract.js";

export const isTaskWindowLabel = (label: string): boolean => /^task-[a-f0-9]{64}$/u.test(label);

export function installTauriTaskWindowsBridge(): void {
  const windowHandle = getCurrentWindow();
  if (windowHandle.label !== "main" && !isTaskWindowLabel(windowHandle.label)) return;
  const api: SovereignTaskWindowsApi = {
    readContext: () => invoke("task_window_request", { request: { action: "readContext" } }),
    open: (taskId, options) => invoke("task_window_request", { request: {
      action: "open", taskId, beside: options?.beside === true,
    } }),
    showInWorkbench: taskId => invoke("task_window_request", { request: { action: "showInWorkbench", taskId } }),
    onWorkbenchTaskRequested(listener) {
      if (windowHandle.label !== "main") return () => undefined;
      let disposed = false;
      let stop: (() => void) | undefined;
      void windowHandle.listen<unknown>("task-window-workbench", (event: TauriEvent<unknown>) => {
        if (disposed) return;
        try { listener(parseTaskWindowId(event.payload)); } catch { /* Invalid native navigation is ignored. */ }
      }).then(unlisten => { if (disposed) unlisten(); else stop = unlisten; }).catch(() => undefined);
      return () => { disposed = true; stop?.(); };
    },
  };
  Object.defineProperty(window, "sovereignTaskWindows", { value: api, configurable: false, enumerable: false, writable: false });
}
