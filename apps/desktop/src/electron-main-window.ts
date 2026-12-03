import { BrowserWindow } from "electron";
import { configureElectronWindowChrome, electronWindowChromeOptions } from "./electron-window-chrome.js";

interface MainWindowController {
  attachWindow(window: BrowserWindow): void;
  detachWindow(window: BrowserWindow): void;
  broadcast(): void;
}

export interface ElectronMainWindowOptions {
  readonly controller: MainWindowController;
  readonly preloadPath: string;
  readonly rendererOrigin: string;
  readonly isTrustedRendererUrl: (url: string) => boolean;
  readonly isPackaged: boolean;
  readonly benchmark: boolean;
  readonly autostart: boolean;
  readonly onCreated: (window: BrowserWindow) => void;
}

export async function createElectronMainWindow(options: ElectronMainWindowOptions): Promise<BrowserWindow> {
  const window = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: "#0a0d12",
    title: "Sovereign Code Runtime",
    ...electronWindowChromeOptions(),
    webPreferences: {
      preload: options.preloadPath,
      zoomFactor: 1.1,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      devTools: !options.isPackaged,
      backgroundThrottling: !options.benchmark,
    },
  });

  // Bind the sender used by IPC before navigation can execute the preload.
  options.onCreated(window);
  configureElectronWindowChrome(window);
  options.controller.attachWindow(window);
  window.on("closed", () => {
    options.controller.detachWindow(window);
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, targetUrl) => {
    if (!options.isTrustedRendererUrl(targetUrl)) {
      event.preventDefault();
    }
  });
  window.webContents.on("will-attach-webview", (event) => {
    event.preventDefault();
  });
  window.once("ready-to-show", () => {
    if (!options.benchmark) {
      window.show();
      if (options.autostart) {
        window.minimize();
      }
    }
  });
  window.webContents.once("did-finish-load", () => {
    options.controller.broadcast();
  });

  await window.loadURL(`${options.rendererOrigin}index.html`);
  return window;
}
