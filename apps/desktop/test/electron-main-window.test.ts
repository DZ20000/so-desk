import { EventEmitter } from "node:events";
import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  construct: vi.fn<(options: BrowserWindowConstructorOptions) => BrowserWindow>(),
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
}));
vi.mock("electron", () => ({
  BrowserWindow: function (options: BrowserWindowConstructorOptions) { return native.construct(options); },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) => native.handlers.set(channel, handler) },
  nativeTheme: { themeSource: "system" },
  screen: {},
}));
import { createElectronMainWindow } from "../src/electron-main-window.js";
import { registerWindowChromeIpc } from "../src/electron-window-chrome.js";
import { WINDOW_CHROME_CHANNEL } from "../src/window-chrome-contract.js";

function fixture() {
  const webContents = Object.assign(new EventEmitter(), {
    mainFrame: {},
    send: vi.fn(),
    setWindowOpenHandler: vi.fn<(handler: () => { action: string }) => void>(),
  });
  const window = Object.assign(new EventEmitter(), {
    webContents,
    loadURL: vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined),
    show: vi.fn(), minimize: vi.fn(), setBackgroundMaterial: vi.fn(),
    isDestroyed: () => false,
    isMaximized: () => false,
  });
  const controller = { attachWindow: vi.fn(), detachWindow: vi.fn(), broadcast: vi.fn() };
  let currentWindow: BrowserWindow | null = null;
  const options = {
    controller,
    preloadPath: "fixture/preload.cjs",
    rendererOrigin: "scr-app://app/",
    isTrustedRendererUrl: (url: string) => url.startsWith("scr-app://app/"),
    isPackaged: true,
    benchmark: false,
    autostart: false,
    onCreated: vi.fn((created: BrowserWindow) => { currentWindow = created; }),
  };
  native.construct.mockReturnValue(window as unknown as BrowserWindow);
  return { window, controller, options, getMainWindow: () => currentWindow };
}

beforeEach(() => native.handlers.clear());

describe("Electron main window creation", () => {
  it("binds and configures the main sender before loadURL can execute preload IPC", async () => {
    const f = fixture();
    const trusted = vi.fn();
    registerWindowChromeIpc(f.getMainWindow, trusted);
    f.window.loadURL.mockImplementation(async () => {
      expect(f.getMainWindow()).toBe(f.window);
      expect(f.controller.attachWindow).toHaveBeenCalledWith(f.window);
      await expect(native.handlers.get(WINDOW_CHROME_CHANNEL)!({
        sender: f.window.webContents, senderFrame: f.window.webContents.mainFrame,
      }, { action: "readState" })).resolves.toEqual({
        maximized: false, material: expect.stringMatching(/^(mica|solid)$/),
      });
    });

    await expect(createElectronMainWindow(f.options)).resolves.toBe(f.window);
    expect(trusted).toHaveBeenCalledTimes(1);
    expect(f.window.loadURL).toHaveBeenCalledWith("scr-app://app/index.html");
    expect(native.construct).toHaveBeenCalledWith(expect.objectContaining({
      width: 1360, height: 860, minWidth: 1040, minHeight: 680, show: false,
      autoHideMenuBar: true, backgroundColor: "#0a0d12", frame: false, titleBarStyle: "hidden",
      webPreferences: {
        preload: "fixture/preload.cjs", zoomFactor: 1.1,
        contextIsolation: true, nodeIntegration: false, sandbox: true,
        webSecurity: true, allowRunningInsecureContent: false,
        devTools: false, backgroundThrottling: true,
      },
    }));
  });

  it("blocks new windows and webviews and checks each navigation against the trusted URL predicate", async () => {
    const f = fixture();
    await createElectronMainWindow(f.options);
    expect(f.window.webContents.setWindowOpenHandler.mock.calls[0]![0]()).toEqual({ action: "deny" });
    const allowed = { preventDefault: vi.fn() };
    const blocked = { preventDefault: vi.fn() };
    const webview = { preventDefault: vi.fn() };
    f.window.webContents.emit("will-navigate", allowed, "scr-app://app/index.html");
    f.window.webContents.emit("will-navigate", blocked, "https://example.com/");
    f.window.webContents.emit("will-attach-webview", webview);
    expect(allowed.preventDefault).not.toHaveBeenCalled();
    expect(blocked.preventDefault).toHaveBeenCalledOnce();
    expect(webview.preventDefault).toHaveBeenCalledOnce();
  });

  it.each([false, true])("shows once at ready-to-show, applies autostart (%s), and retains controller lifecycle", async autostart => {
    const f = fixture();
    f.options.autostart = autostart;
    await createElectronMainWindow(f.options);
    expect(f.window.show).not.toHaveBeenCalled();
    f.window.emit("ready-to-show");
    f.window.emit("ready-to-show");
    expect(f.window.show).toHaveBeenCalledOnce();
    expect(f.window.minimize).toHaveBeenCalledTimes(autostart ? 1 : 0);
    if (autostart) expect(f.window.show.mock.invocationCallOrder[0]).toBeLessThan(f.window.minimize.mock.invocationCallOrder[0]!);
    expect(f.controller.broadcast).not.toHaveBeenCalled();
    f.window.webContents.emit("did-finish-load");
    f.window.webContents.emit("did-finish-load");
    expect(f.controller.broadcast).toHaveBeenCalledOnce();
    f.window.emit("closed");
    expect(f.controller.detachWindow).toHaveBeenCalledWith(f.window);
  });

  it("keeps benchmark windows hidden and unthrottled while preserving development devtools", async () => {
    const f = fixture();
    Object.assign(f.options, { benchmark: true, autostart: true, isPackaged: false });
    await createElectronMainWindow(f.options);
    f.window.emit("ready-to-show");
    f.window.webContents.emit("did-finish-load");
    expect(f.window.show).not.toHaveBeenCalled();
    expect(f.window.minimize).not.toHaveBeenCalled();
    expect(f.controller.broadcast).toHaveBeenCalledOnce();
    expect(native.construct.mock.calls[0]![0].webPreferences).toMatchObject({ devTools: true, backgroundThrottling: false });
  });

  it("keeps creation pending until navigation settles and propagates its failure", async () => {
    const f = fixture();
    let rejectLoad!: (reason: Error) => void;
    f.window.loadURL.mockImplementation(() => new Promise<void>((_resolve, reject) => { rejectLoad = reject; }));
    const create = createElectronMainWindow(f.options);
    expect(f.getMainWindow()).toBe(f.window);
    const failed = expect(create).rejects.toThrow("fixture navigation failed");
    rejectLoad(new Error("fixture navigation failed"));
    await failed;
    expect(f.window.show).not.toHaveBeenCalled();
  });
});
