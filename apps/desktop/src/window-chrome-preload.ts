import { contextBridge, ipcRenderer } from "electron";
import {
  WINDOW_CHROME_CHANNEL, WINDOW_CHROME_CHANGED_CHANNEL,
  type SovereignWindowChromeApi, type WindowChromeRequest, type WindowChromeState,
} from "./window-chrome-contract.js";

export function installWindowChromePreload(): void {
  const action = async (request: WindowChromeRequest): Promise<void> => { await ipcRenderer.invoke(WINDOW_CHROME_CHANNEL, request); };
  const api: SovereignWindowChromeApi = {
    dragMode: "native",
    readState: () => ipcRenderer.invoke(WINDOW_CHROME_CHANNEL, { action: "readState" }) as Promise<WindowChromeState>,
    minimize: () => action({ action: "minimize" }),
    toggleMaximize: () => action({ action: "toggleMaximize" }),
    close: () => action({ action: "close" }),
    setTheme: theme => action({ action: "setTheme", theme }),
    setLayoutMode: mode => action({ action: "setLayoutMode", mode }),
    onStateChanged(listener) {
      const handler = (_event: Electron.IpcRendererEvent, state: WindowChromeState) => listener(state);
      ipcRenderer.on(WINDOW_CHROME_CHANGED_CHANNEL, handler);
      return () => { ipcRenderer.removeListener(WINDOW_CHROME_CHANGED_CHANNEL, handler); };
    },
  };
  contextBridge.exposeInMainWorld("sovereignWindow", api);
}
