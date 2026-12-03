import { EventEmitter } from "node:events";
import type { BrowserWindow, BrowserWindowConstructorOptions, IpcMainInvokeEvent } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  create: vi.fn<(options: BrowserWindowConstructorOptions) => BrowserWindow>(),
  windows: new Map<object, BrowserWindow>(),
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
}));
vi.mock("electron", () => ({
  BrowserWindow: Object.assign(function (options: BrowserWindowConstructorOptions) { return native.create(options); }, {
    fromWebContents: (contents: object) => native.windows.get(contents) ?? null,
  }),
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) => native.handlers.set(name, handler) },
  nativeTheme: { themeSource: "system" },
  screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
}));
import { ElectronTaskWindows, taskAttachmentParent } from "../src/electron-task-windows.js";
import { registerWindowChromeIpc } from "../src/electron-window-chrome.js";
import { WINDOW_CHROME_CHANNEL } from "../src/window-chrome-contract.js";
import { TASK_WINDOW_CHANNEL, TASK_WINDOW_WORKBENCH_CHANNEL, parseTaskWindowRequest } from "../src/task-window-contract.js";
import type { DesktopRunRecord, DesktopTaskDetail } from "../src/shared.js";

const url = "scr-app://app/index.html";
function makeWindow(main = false) {
  let destroyed = false, maximized = false;
  let bounds = { x: 0, y: 0, width: main ? 1360 : 600, height: 860 };
  let minimum = [main ? 1040 : 360, main ? 680 : 560];
  const webContents = Object.assign(new EventEmitter(), {
    mainFrame: { url }, send: vi.fn(), setWindowOpenHandler: vi.fn(),
  });
  const window = Object.assign(new EventEmitter(), {
    webContents, isDestroyed: () => destroyed, isMaximized: () => maximized, isMinimized: () => false,
    getBounds: () => ({ ...bounds }), getNormalBounds: () => ({ ...bounds }), getMinimumSize: () => [...minimum],
    setBounds: vi.fn((value: typeof bounds) => { bounds = { ...value }; }),
    setMinimumSize: vi.fn((width: number, height: number) => { minimum = [width, height]; }),
    setBackgroundMaterial: vi.fn(), maximize: vi.fn(() => { maximized = true; }),
    unmaximize: vi.fn(() => { maximized = false; }), minimize: vi.fn(), restore: vi.fn(),
    show: vi.fn(), focus: vi.fn(),
    destroy: vi.fn(() => { destroyed = true; window.emit("closed"); }),
    close: vi.fn(() => { destroyed = true; window.emit("closed"); }),
    loadURL: vi.fn(async (value: string) => { webContents.mainFrame.url = value; }),
  });
  native.windows.set(webContents, window as unknown as BrowserWindow);
  return window;
}
type FakeWindow = ReturnType<typeof makeWindow>;
const sender = (window: FakeWindow) => ({ sender: window.webContents, senderFrame: window.webContents.mainFrame }) as unknown as IpcMainInvokeEvent;
function setup() {
  const main = makeWindow(true);
  const created: FakeWindow[] = [];
  native.create.mockImplementation(() => { const next = makeWindow(); created.push(next); return next as unknown as BrowserWindow; });
  const controller = {
    taskDetail: vi.fn(async (taskId: string) => ({ task: { id: taskId, title: "Task " + taskId } }) as DesktopTaskDetail),
    attachTaskWindow: vi.fn(), detachTaskWindow: vi.fn(), broadcast: vi.fn(), shutdown: vi.fn(),
  };
  const manager = new ElectronTaskWindows({
    controller, mainWindow: () => main as unknown as BrowserWindow,
    preloadPath: "fixture/preload.cjs", rendererUrl: url, isPackaged: true,
  });
  manager.register();
  const call = (request: unknown, window = main) => native.handlers.get(TASK_WINDOW_CHANNEL)!(sender(window), request);
  const open = (taskId: string, beside = false, window = main) => call({ action: "open", taskId, beside }, window);
  return { main, created, controller, manager, call, open };
}
beforeEach(() => { native.create.mockReset(); native.windows.clear(); native.handlers.clear(); });

describe("registered Electron Task windows", () => {
  it("reuses the same Task, coalesces concurrent opens and keeps different Tasks independent", async () => {
    const f = setup();
    expect(await f.call({ action: "readContext" })).toEqual({ kind: "main" });
    const [first, repeated] = await Promise.all([f.open("a"), f.open("a")]);
    expect(first).toEqual({ taskId: "a", outcome: "opened" });
    expect(repeated).toEqual({ taskId: "a", outcome: "focused" });
    expect(native.create).toHaveBeenCalledOnce();
    expect(await f.call({ action: "readContext" }, f.created[0]!)).toEqual({ kind: "task", taskId: "a" });
    await f.open("b");
    expect(native.create).toHaveBeenCalledTimes(2);
    expect(f.created[0]).not.toBe(f.created[1]);
    f.created[0]!.close();
    expect(f.controller.detachTaskWindow).toHaveBeenCalledWith(f.created[0]);
    expect(f.main.close).not.toHaveBeenCalled();
    expect(f.created[1]!.isDestroyed()).toBe(false);
    expect(f.controller.shutdown).not.toHaveBeenCalled();
    await f.open("a");
    expect(native.create).toHaveBeenCalledTimes(3);
  });

  it("registers the child before preload IPC and restricts navigation and webview creation", async () => {
    const f = setup();
    native.create.mockImplementationOnce(() => {
      const child = makeWindow(); f.created.push(child);
      child.loadURL.mockImplementation(async () => {
        expect(f.manager.context(sender(child))).toEqual({ kind: "task", taskId: "a" });
      });
      return child as unknown as BrowserWindow;
    });
    await f.open("a");
    const child = f.created[0]!;
    expect(native.create).toHaveBeenCalledWith(expect.objectContaining({
      webPreferences: expect.objectContaining({ contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true }),
    }));
    expect(child.webContents.setWindowOpenHandler.mock.calls[0]![0]()).toEqual({ action: "deny" });
    const event = { preventDefault: vi.fn() };
    child.webContents.emit("will-navigate", event, "https://example.com/");
    child.webContents.emit("will-attach-webview", event);
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
  });

  it("rejects unregistered frames, subframes, altered URLs and cross-Task operations", async () => {
    const f = setup();
    await f.open("a");
    const child = f.created[0]!;
    expect(() => f.manager.context(sender(makeWindow()))).toThrow("not registered");
    expect(() => f.manager.context({ ...sender(child), senderFrame: {} } as IpcMainInvokeEvent)).toThrow("registered application frame");
    await expect(f.open("b", false, child)).rejects.toThrow("different Task");
    await expect(f.call({ action: "showInWorkbench", taskId: "b" }, child)).rejects.toThrow("different Task");
    expect(() => f.manager.assertTaskSender(sender(child), undefined)).toThrow("different Task");
    expect(() => f.manager.assertTaskSender(sender(child), null)).not.toThrow();
    child.webContents.mainFrame.url = "https://example.com/";
    expect(() => f.manager.context(sender(child))).toThrow("registered application frame");
    expect(f.controller.taskDetail).toHaveBeenCalledTimes(1);
  });

  it("returns to the existing workbench and arranges beside it without opening a second host", async () => {
    const f = setup();
    await f.open("a", true);
    const child = f.created[0]!;
    expect(child.getBounds().x).toBeGreaterThanOrEqual(f.main.getBounds().x + f.main.getBounds().width);
    await f.call({ action: "showInWorkbench", taskId: "a" }, child);
    expect(f.main.webContents.send).toHaveBeenCalledWith(TASK_WINDOW_WORKBENCH_CHANNEL, "a");
    expect(f.main.focus).toHaveBeenCalled();
    expect(f.controller.shutdown).not.toHaveBeenCalled();
    expect(native.create).toHaveBeenCalledOnce();
  });

  it("binds chrome controls to their sender and refuses child mode changes", async () => {
    const f = setup(); await f.open("a");
    const child = f.created[0]!;
    registerWindowChromeIpc(event => f.manager.window(event), event => { f.manager.context(event); },
      window => window === f.main as unknown as BrowserWindow);
    const chrome = native.handlers.get(WINDOW_CHROME_CHANNEL)!;
    await chrome(sender(child), { action: "minimize" });
    expect(child.minimize).toHaveBeenCalledOnce();
    expect(f.main.minimize).not.toHaveBeenCalled();
    await expect(chrome(sender(child), { action: "setLayoutMode", mode: "simple" })).rejects.toThrow("independent");
    await chrome(sender(child), { action: "close" });
    expect(child.close).toHaveBeenCalledOnce();
    expect(f.main.close).not.toHaveBeenCalled();
  });

  it("checks run producer identity before returning or cancelling another Task's run", async () => {
    const f = setup(); await f.open("a");
    const child = f.created[0]!;
    const run = (metadata: object, taskId?: string) => ({ metadata, ...(taskId ? { taskId } : {}) }) as DesktopRunRecord;
    const own = run({ taskId: "a" }), other = run({ taskId: "b" }), conflict = run({ taskId: "b" }, "a");
    expect(f.manager.filterRuns(sender(child), [own, other, conflict])).toEqual([own]);
    expect(() => f.manager.assertRun(sender(child), other)).toThrow("does not belong");
    expect(() => f.manager.assertRun(sender(child), conflict)).toThrow("does not belong");
    expect(f.manager.filterRuns(sender(f.main), [own, other])).toEqual([own, other]);
  });

  it("keeps attachment dialogs on the authenticated sender and releases their per-Task lock", async () => {
    const f = setup(); await f.open("a");
    const child = f.created[0]!;
    let release!: () => void;
    const held = f.manager.withAttachmentSender(sender(child), "a", async () => {
      expect(taskAttachmentParent("a", f.main as unknown as BrowserWindow)).toBe(child);
      await new Promise<void>(resolve => { release = resolve; });
    });
    await expect(f.manager.withAttachmentSender(sender(f.main), "a", async () => undefined)).rejects.toThrow("already open");
    await expect(f.manager.withAttachmentSender(sender(child), "b", async () => undefined)).rejects.toThrow("different Task");
    release(); await held;
    expect(taskAttachmentParent("a", f.main as unknown as BrowserWindow)).toBe(f.main);
  });

  it("rejects URL/window-handle injection, inherited actions and unknown fields", () => {
    for (const input of [
      { action: "open", taskId: "a", beside: false, url: "https://example.com" },
      { action: "showInWorkbench", taskId: "a", windowId: "main" },
      Object.assign(Object.create({ action: "open" }), { taskId: "a", beside: false, extra: true }),
      { action: "open", taskId: "../wrong task", beside: false },
    ]) expect(() => parseTaskWindowRequest(input)).toThrow();
  });
});
