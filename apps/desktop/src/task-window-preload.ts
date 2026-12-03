import { contextBridge, ipcRenderer } from "electron";
import {
  TASK_WINDOW_CHANNEL, TASK_WINDOW_WORKBENCH_CHANNEL, parseTaskWindowId,
  type SovereignTaskWindowsApi,
} from "./task-window-contract.js";

export function installTaskWindowsPreload(): void {
  const api: SovereignTaskWindowsApi = {
    readContext: () => ipcRenderer.invoke(TASK_WINDOW_CHANNEL, { action: "readContext" }),
    open: (taskId, options) => ipcRenderer.invoke(TASK_WINDOW_CHANNEL, {
      action: "open", taskId, beside: options?.beside === true,
    }),
    showInWorkbench: taskId => ipcRenderer.invoke(TASK_WINDOW_CHANNEL, { action: "showInWorkbench", taskId }),
    onWorkbenchTaskRequested(listener) {
      const handler = (_event: Electron.IpcRendererEvent, value: unknown) => {
        try { listener(parseTaskWindowId(value)); } catch { /* Invalid native navigation is ignored. */ }
      };
      ipcRenderer.on(TASK_WINDOW_WORKBENCH_CHANNEL, handler);
      return () => ipcRenderer.removeListener(TASK_WINDOW_WORKBENCH_CHANNEL, handler);
    },
  };
  contextBridge.exposeInMainWorld("sovereignTaskWindows", api);
}
