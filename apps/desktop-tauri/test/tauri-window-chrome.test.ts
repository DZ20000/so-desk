import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SovereignWindowChromeApi } from "../../desktop/src/window-chrome-contract.js";
const fixture = vi.hoisted(() => ({ label: "main", invoke: vi.fn(), onResized: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fixture.invoke }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: fixture.label, onResized: fixture.onResized }) }));
import { installTauriWindowChrome } from "../src/window-chrome.js";
afterEach(() => vi.unstubAllGlobals());

describe("Tauri window chrome bridge", () => {
  it.each([
    ["main.json", "main"],
    ["renderer-preflight.json", "renderer-preflight-*"],
  ])("pairs event listening with cancellation without granting emission in %s", (filename, windowLabel) => {
    const capability = JSON.parse(readFileSync(new URL("../src-tauri/capabilities/" + filename, import.meta.url), "utf8")) as {
      windows: string[];
      permissions: Array<string | { identifier: string }>;
    };
    const permissions = capability.permissions.map(permission => typeof permission === "string" ? permission : permission.identifier);
    expect(capability.windows).toEqual([windowLabel]);
    expect(permissions.filter(permission => permission.startsWith("core:event:"))).toEqual([
      "core:event:allow-listen",
      "core:event:allow-unlisten",
    ]);
    expect(permissions).not.toContain("core:default");
  });

  it.each(["approval", "renderer-preflight-candidate"])("does not install chrome commands in %s", label => {
    fixture.label = label; vi.stubGlobal("window", {});
    installTauriWindowChrome();
    expect("sovereignWindow" in window).toBe(false);
    expect(fixture.invoke).not.toHaveBeenCalled();
  });

  it("uses a fixed command without any renderer-selected window label", async () => {
    fixture.label = "main"; fixture.invoke.mockResolvedValue({ maximized: false, material: "solid" }); vi.stubGlobal("window", {});
    installTauriWindowChrome();
    const api = window.sovereignWindow as SovereignWindowChromeApi;
    await api.readState(); await api.minimize(); await api.toggleMaximize(); await api.close();
    if (api.dragMode === "command") await api.startDragging();
    await api.setTheme("dark"); await api.setLayoutMode("simple");
    expect(fixture.invoke.mock.calls).toEqual([
      ["window_chrome", { request: { action: "readState" } }],
      ["window_chrome", { request: { action: "minimize" } }],
      ["window_chrome", { request: { action: "toggleMaximize" } }],
      ["window_chrome", { request: { action: "close" } }],
      ["window_chrome", { request: { action: "startDragging" } }],
      ["window_chrome", { request: { action: "setTheme", theme: "dark" } }],
      ["window_chrome", { request: { action: "setLayoutMode", mode: "simple" } }],
    ]);
  });

  it("detaches a subscription even when it resolves after disposal", async () => {
    fixture.label = "main"; vi.stubGlobal("window", {});
    let complete!: (stop: () => void) => void;
    fixture.onResized.mockReturnValue(new Promise<() => void>(resolve => { complete = resolve; }));
    installTauriWindowChrome();
    const listener = vi.fn(); const stop = vi.fn();
    const dispose = window.sovereignWindow!.onStateChanged(listener);
    dispose(); complete(stop); await Promise.resolve();
    await fixture.onResized.mock.calls[0]![0]();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalled();
    expect(fixture.invoke).not.toHaveBeenCalled();
  });
});
