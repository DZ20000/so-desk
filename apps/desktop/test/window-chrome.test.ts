import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserWindow } from "electron";
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>());
vi.mock("electron", () => ({
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(name, handler) },
  nativeTheme: { themeSource: "system" },
  screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
}));
import { configureElectronWindowChrome, registerWindowChromeIpc } from "../src/electron-window-chrome.js";
import { compactWindowBounds, createWindowLayout } from "../src/window-layout.js";
import { WINDOW_CHROME_CHANNEL, parseWindowChromeRequest } from "../src/window-chrome-contract.js";

function fixture() {
  let maximized = false;
  let bounds = { x: 10, y: 20, width: 1200, height: 800 };
  let minimum = [1040, 680];
  const window = {
    webContents: { mainFrame: {}, send: vi.fn() },
    isDestroyed: () => false,
    isMaximized: () => maximized,
    maximize: vi.fn(() => { maximized = true; }),
    unmaximize: vi.fn(() => { maximized = false; }),
    minimize: vi.fn(), close: vi.fn(), setBackgroundMaterial: vi.fn(), on: vi.fn(),
    getNormalBounds: () => ({ ...bounds }),
    getBounds: () => ({ ...bounds }),
    getMinimumSize: () => [...minimum],
    setMinimumSize: vi.fn((width: number, height: number) => { minimum = [width, height]; }),
    setBounds: vi.fn((next: typeof bounds) => { bounds = { ...next }; }),
  };
  const native = window as unknown as BrowserWindow;
  const trusted = vi.fn();
  configureElectronWindowChrome(native);
  registerWindowChromeIpc(() => native, trusted);
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  const call = (request: unknown, sender: unknown = event) => handlers.get(WINDOW_CHROME_CHANNEL)!(sender, request);
  return { window, native, trusted, call, event };
}
beforeEach(() => handlers.clear());

describe("sender-bound window chrome", () => {
  it("rejects another window, a subframe and untrusted URLs before window operations", async () => {
    const f = fixture();
    await expect(f.call({ action: "close" }, { ...f.event, sender: {} })).rejects.toThrow("main application frame");
    await expect(f.call({ action: "close" }, { ...f.event, senderFrame: {} })).rejects.toThrow("main application frame");
    f.trusted.mockImplementationOnce(() => { throw new Error("Untrusted URL"); });
    await expect(f.call({ action: "close" })).rejects.toThrow("Untrusted URL");
    expect(f.window.close).not.toHaveBeenCalled();
  });

  it("supports only fixed actions and closes through the normal close event path", async () => {
    const f = fixture();
    await expect(f.call({ action: "readState" })).resolves.toEqual({ maximized: false, material: expect.stringMatching(/^(mica|solid)$/) });
    await f.call({ action: "toggleMaximize" });
    await expect(f.call({ action: "readState" })).resolves.toEqual({ maximized: true, material: expect.stringMatching(/^(mica|solid)$/) });
    await f.call({ action: "toggleMaximize" }); await f.call({ action: "minimize" }); await f.call({ action: "close" });
    expect(f.window.maximize).toHaveBeenCalledTimes(1);
    expect(f.window.unmaximize).toHaveBeenCalledTimes(1);
    expect(f.window.minimize).toHaveBeenCalledTimes(1);
    expect(f.window.close).toHaveBeenCalledTimes(1);
    for (const request of [
      { action: "close", label: "approval" }, { action: "destroy" },
      { action: "setLayoutMode", mode: "simple", width: 1 },
      { action: "setLayoutMode", mode: "other" },
      { action: "setTheme", theme: { toString: () => "dark" } },
    ]) await expect(f.call(request)).rejects.toThrow("invalid");
    expect(f.window.close).toHaveBeenCalledTimes(1);
  });

  it("does not accept inherited actions or coerce arbitrary objects into action names", () => {
    expect(() => parseWindowChromeRequest(Object.assign(Object.create({ action: "setTheme" }), { theme: "dark", ignored: true }))).toThrow("invalid");
    const toString = vi.fn(() => "close");
    expect(() => parseWindowChromeRequest({ action: { toString } })).toThrow("invalid");
    expect(toString).not.toHaveBeenCalled();
  });
});

describe("fixed shell layout restoration", () => {
  it.each([false, true])("restores full normal bounds and previous maximization (%s)", initiallyMaximized => {
    const f = fixture();
    if (initiallyMaximized) f.window.maximize();
    const layout = createWindowLayout(f.native);
    layout("simple");
    expect(f.window.getNormalBounds()).toEqual({ x: 10, y: 20, width: 480, height: 720 });
    f.window.setBounds({ x: 40, y: 50, width: 500, height: 650 });
    f.window.maximize();
    layout("full");
    expect(f.window.getNormalBounds()).toEqual({ x: 10, y: 20, width: 1200, height: 800 });
    expect(f.window.isMaximized()).toBe(initiallyMaximized);
    expect(f.window.getMinimumSize()).toEqual([1040, 680]);
  });

  it("clamps a compact window to a small or negatively positioned monitor work area", () => {
    expect(compactWindowBounds({ x: 1000, y: 800, width: 1200, height: 800 }, { x: -400, y: 0, width: 400, height: 500 }))
      .toEqual({ x: -400, y: 0, width: 400, height: 500 });
  });

  it("rolls back bounds and minimum size when the requested transition fails", () => {
    const f = fixture(); const layout = createWindowLayout(f.native);
    f.window.setBounds.mockImplementationOnce(() => { throw new Error("fixture resize failed"); });
    expect(() => layout("simple")).toThrow("fixture resize failed");
    expect(f.window.getNormalBounds()).toEqual({ x: 10, y: 20, width: 1200, height: 800 });
    expect(f.window.getMinimumSize()).toEqual([1040, 680]);
  });
});
