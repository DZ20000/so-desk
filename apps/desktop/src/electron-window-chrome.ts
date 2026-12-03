import { ipcMain, nativeTheme, type BrowserWindow, type BrowserWindowConstructorOptions, type IpcMainInvokeEvent } from "electron";
import { release } from "node:os";
import { createWindowLayout } from "./window-layout.js";
import {
  WINDOW_CHROME_CHANNEL, WINDOW_CHROME_CHANGED_CHANNEL, parseWindowChromeRequest,
  type WindowChromeState,
} from "./window-chrome-contract.js";

const layouts = new WeakMap<BrowserWindow, ReturnType<typeof createWindowLayout>>();
const materials = new WeakMap<BrowserWindow, WindowChromeState["material"]>();

function readState(window: BrowserWindow): WindowChromeState {
  return { maximized: window.isMaximized(), material: materials.get(window) ?? "solid" };
}

export function electronWindowChromeOptions(): BrowserWindowConstructorOptions {
  // CSS supplies the draggable region; the renderer never receives an OS handle.
  return { titleBarStyle: "hidden", frame: false };
}

export function configureElectronWindowChrome(window: BrowserWindow): void {
  layouts.set(window, createWindowLayout(window));
  materials.set(window, "solid");
  if (process.platform === "win32" && Number(release().split(".")[2]) >= 22621) {
    try {
      window.setBackgroundMaterial("mica");
      materials.set(window, "mica");
    } catch { /* Unsupported compositor settings retain the ordinary opaque background. */ }
  }
  const publish = () => {
    if (!window.isDestroyed()) window.webContents.send(WINDOW_CHROME_CHANGED_CHANNEL, readState(window));
  };
  window.on("maximize", publish);
  window.on("unmaximize", publish);
}

export function registerWindowChromeIpc(
  getWindow: (event: IpcMainInvokeEvent) => BrowserWindow | null,
  assertTrustedSender: (event: IpcMainInvokeEvent) => void,
  allowsLayout: (window: BrowserWindow) => boolean = () => true,
): void {
  ipcMain.handle(WINDOW_CHROME_CHANNEL, async (event, input: unknown) => {
    assertTrustedSender(event);
    const window = getWindow(event);
    if (window === null || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error("Window controls require the main application frame.");
    }
    const request = parseWindowChromeRequest(input);
    switch (request.action) {
      case "readState": return readState(window);
      case "minimize": window.minimize(); return;
      case "toggleMaximize": if (window.isMaximized()) window.unmaximize(); else window.maximize(); return;
      case "close": window.close(); return;
      case "setTheme": nativeTheme.themeSource = request.theme; return;
      case "setLayoutMode": {
        if (!allowsLayout(window)) throw new Error("Task window layout is independent of the workbench.");
        const layout = layouts.get(window);
        if (!layout) throw new Error("Window controls are not initialized.");
        layout(request.mode); return;
      }
      case "startDragging": throw new Error("This shell uses its native draggable region.");
    }
  });
}
