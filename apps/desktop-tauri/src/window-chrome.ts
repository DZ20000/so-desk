import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTaskWindowLabel } from "./task-windows.js";
import type { SovereignWindowChromeApi, WindowChromeRequest, WindowChromeState } from "../../desktop/src/window-chrome-contract.js";

export function installTauriWindowChrome(): void {
  const current = getCurrentWindow();
  if (current.label !== "main" && !isTaskWindowLabel(current.label)) return;
  const command = current.label === "main" ? "window_chrome" : "task_window_chrome";
  const action = async (request: WindowChromeRequest): Promise<void> => { await invoke(command, { request }); };
  const readState = () => invoke<WindowChromeState>(command, { request: { action: "readState" } });
  const api: SovereignWindowChromeApi = {
    dragMode: "command",
    readState,
    minimize: () => action({ action: "minimize" }),
    toggleMaximize: () => action({ action: "toggleMaximize" }),
    close: () => action({ action: "close" }),
    startDragging: () => action({ action: "startDragging" }),
    setTheme: theme => action({ action: "setTheme", theme }),
    setLayoutMode: mode => action({ action: "setLayoutMode", mode }),
    onStateChanged(listener) {
      let disposed = false;
      let revision = 0;
      let stop: (() => void) | undefined;
      void current.onResized(async () => {
        if (disposed) return;
        const reading = ++revision;
        try { const state = await readState(); if (!disposed && reading === revision) listener(state); }
        catch { /* A closing window no longer has readable state. */ }
      }).then(unlisten => { if (disposed) unlisten(); else stop = unlisten; })
        .catch(() => { /* A closing/preflight window cannot subscribe. */ });
      return () => { disposed = true; ++revision; stop?.(); };
    },
  };
  Object.defineProperty(window, "sovereignWindow", { value: api, configurable: false, enumerable: false, writable: false });
}
