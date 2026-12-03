// @vitest-environment jsdom
import { act, fireEvent, screen } from "@testing-library/react";
import { createElement, useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type MainModule = typeof import("../../../src/renderer/app/main.js");
const SHELL = "../../../src/renderer/app/shell/Shell.js";
const TASK_SHELL = "../../../src/renderer/app/shell/TaskWindowShell.js";
const SYNC = "../../../src/renderer/state/runtime-state.js";
let main: MainModule | undefined;
let failImport = false;
let failFirstRender = false;
let factoryReached = false;
let activeShells = 0;
let activeOwners = 0;
let currentWindowLabel = "main";
let synchronousFailure: "create" | "render" | null = null;
let rootsCreated = 0;
let rootsUnmounted = 0;
const nativeCalls: string[] = [];
const close = vi.fn<() => Promise<void>>();
const stopSync = vi.fn<() => void>();
const startSync = vi.fn<() => () => void>();
const invoke = vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>();
const setZoom = vi.fn<() => Promise<void>>();
const setTaskScale = vi.fn<(scale: number) => Promise<void>>();

/** Only the child surface is controlled. Entry, mount, providers, App and boundary remain real. */
function ControlledShell() {
  const [failed, setFailed] = useState(false);
  useEffect(() => { activeShells += 1; return () => { activeShells -= 1; }; }, []);
  if (failFirstRender || failed) throw new Error(failed ? "fixture child failed after ready" : "fixture first render failed");
  return createElement("main", { "data-testid": "entry-controlled-shell" },
    createElement("h1", null, "Real entry committed its child"),
    createElement("button", { type: "button", onClick: () => setFailed(true) }, "Trigger child render failure"));
}

function assertNoRuntimeWrite() {
  expect(nativeCalls.filter(name => name !== "setUiScale")).toEqual([]);
}

function assertIndependentFailure() {
  const state = document.querySelector<HTMLElement>('[data-testid="startup-state"]');
  expect(state?.dataset.phase, JSON.stringify({ phase: state?.dataset.phase, hidden: state?.hidden,
    appChildren: document.querySelector("#app")?.childElementCount, activeOwners, activeShells })).toBe("error");
  expect(state?.hidden).toBe(false);
  expect(state?.closest("#app")).toBeNull();
  const detail = document.querySelector<HTMLElement>('[data-testid="startup-error"]');
  expect(detail?.hidden).toBe(false);
  expect(detail?.textContent?.trim().length).toBeGreaterThan(0);
  const button = screen.getByRole("button", { name: "Close window" });
  expect(button.closest("#app")).toBeNull();
  expect(button.hasAttribute("disabled")).toBe(false);
  expect(document.querySelector("#app")?.childElementCount).toBe(0);
  expect(document.querySelectorAll('[data-testid="startup-state"]')).toHaveLength(1);
  return button;
}

/** Do not await the commit-dependent entry import inside act's callback: flush real commits. */
async function loadActualEntry(native = false) {
  const result: { settled: boolean; error?: unknown } = { settled: false };
  const loading = native ? import("../../../../desktop-tauri/src/main.js") : import("../../../src/renderer/app/entry.js");
  void loading.then(
    () => { result.settled = true; },
    error => { result.error = error; result.settled = true; },
  );
  const deadline = Date.now() + 10_000;
  while (!result.settled && Date.now() < deadline) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  expect(result.settled, "the actual entry must settle after its real commit or failure").toBe(true);
  if (startSync.mock.calls.length > 0) main = await import("../../../src/renderer/app/main.js");
  return result;
}

async function mountAgain(container: HTMLElement) {
  let settled = false;
  let error: unknown;
  void main!.mount(container, { requireNonce: true }).then(
    () => { settled = true; }, caught => { error = caught; settled = true; },
  );
  const deadline = Date.now() + 2_000;
  while (!settled && Date.now() < deadline) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  expect(settled).toBe(true);
  expect(error).toBeUndefined();
}

beforeEach(() => {
  vi.resetModules();
  main = undefined;
  failImport = false; failFirstRender = false; factoryReached = false;
  activeShells = 0; activeOwners = 0; nativeCalls.length = 0;
  synchronousFailure = null; rootsCreated = 0; rootsUnmounted = 0;
  currentWindowLabel = "main";
  close.mockReset().mockResolvedValue(undefined);
  stopSync.mockReset().mockImplementation(() => { activeOwners -= 1; });
  startSync.mockReset().mockImplementation(() => { activeOwners += 1; return stopSync; });
  setZoom.mockReset().mockResolvedValue(undefined);
  setTaskScale.mockReset().mockResolvedValue(undefined);
  invoke.mockReset().mockImplementation(async (command, args) => {
    if (command === "renderer_update_take_handoff") return null;
    if (command === "task_window_set_ui_scale") return setTaskScale(args?.scale as number);
    if (command === "ui_ready") {
      const payload = args?.payload as { startupError: string | null };
      if (payload.startupError !== null) throw new Error("Native fixture rejected negative readiness.");
      return undefined;
    }
    if ((command === "window_chrome" || command === "task_window_chrome") &&
      (args?.request as { action?: string })?.action === "close") return close();
    throw new Error(`Unexpected native IPC in entry recovery: ${command}`);
  });
  document.body.innerHTML = '<div id="app"></div>';
  document.head.querySelectorAll('meta[property="csp-nonce"],meta[name="csp-nonce"]').forEach(node => node.remove());
  const nonce = document.createElement("meta");
  nonce.setAttribute("property", "csp-nonce"); nonce.nonce = "0123456789-entry-recovery-fixture";
  document.head.append(nonce);
  localStorage.clear();
  localStorage.setItem("sovereign.ui.settings.v1", JSON.stringify({ language: "en", theme: "light", experienceMode: "full" }));
  Object.defineProperty(window, "matchMedia", { configurable: true, value: vi.fn(() => ({ matches: false,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() })) });
  if (typeof performance.getEntriesByType !== "function") {
    Object.defineProperty(performance, "getEntriesByType", { configurable: true, value: () => [] });
  }
  const methods = new Map<string, () => Promise<void>>();
  Object.defineProperty(window, "sovereign", { configurable: true, value: new Proxy({}, {
    get(_target, name) {
      if (typeof name !== "string" || name === "then") return undefined;
      if (!methods.has(name)) methods.set(name, async () => { nativeCalls.push(name); });
      return methods.get(name);
    },
  }) });
  Object.defineProperty(window, "sovereignWindow", { configurable: true, value: {
    close, setTheme: vi.fn().mockResolvedValue(undefined), setLayoutMode: vi.fn().mockResolvedValue(undefined),
    readState: vi.fn().mockResolvedValue({ maximized: false, material: "solid" }), dragMode: "native",
    minimize: vi.fn().mockResolvedValue(undefined), toggleMaximize: vi.fn().mockResolvedValue(undefined),
    onStateChanged: vi.fn(() => vi.fn()),
  } });
  const handoff = Object.getOwnPropertyDescriptor(window, "__SOVEREIGN_RENDERER_HANDOFF__");
  if (handoff === undefined || handoff.configurable) {
    Object.defineProperty(window, "__SOVEREIGN_RENDERER_HANDOFF__", { configurable: true, value: null });
  } else {
    // A preceding real Tauri entry deliberately sealed this same null fixture.
    expect(handoff.value).toBeNull();
  }
  vi.doMock(SHELL, () => {
    factoryReached = true;
    if (failImport) throw new Error("fixture lazy child dependency import failed");
    return { Shell: ControlledShell };
  });
  vi.doMock(TASK_SHELL, () => ({ TaskWindowShell: ControlledShell }));
  vi.doMock(SYNC, async importOriginal => ({ ...await importOriginal<Record<string, unknown>>(), startRuntimeStateSync: startSync }));
  vi.doMock("react-dom/client", async importOriginal => {
    const actual = await importOriginal<typeof import("react-dom/client")>();
    return { ...actual, createRoot: (...args: Parameters<typeof actual.createRoot>) => {
      if (synchronousFailure === "create") throw new Error("fixture synchronous createRoot failure");
      const root = actual.createRoot(...args);
      rootsCreated += 1;
      const unmount = root.unmount.bind(root);
      root.unmount = () => { rootsUnmounted += 1; unmount(); };
      if (synchronousFailure === "render") root.render = () => { throw new Error("fixture synchronous root.render failure"); };
      return root;
    } };
  });
  vi.doMock("@tauri-apps/api/core", () => ({ invoke }));
  vi.doMock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom }) }));
  vi.doMock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: currentWindowLabel }) }));
  vi.doMock("../../../../desktop-tauri/src/bridge.js", async importOriginal => ({
    ...await importOriginal<typeof import("../../../../desktop-tauri/src/bridge.js")>(),
    // Keep the real main/Task scale route; only installation of the surrounding native API is controlled.
    installTauriSovereignBridge: vi.fn(),
  }));
  // React logs caught test errors. This does not change the boundary or its result.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  await act(async () => { main?.unmount(); });
  vi.doUnmock(SHELL); vi.doUnmock(TASK_SHELL); vi.doUnmock(SYNC);
  vi.doUnmock("react-dom/client");
  vi.doUnmock("@tauri-apps/api/core"); vi.doUnmock("@tauri-apps/api/webview"); vi.doUnmock("@tauri-apps/api/window");
  vi.doUnmock("../../../../desktop-tauri/src/bridge.js");
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("the actual V2 entry and framework-independent recovery", () => {
  it("shows an independent usable Close when the real lazy entry dependency cannot import", async () => {
    failImport = true;
    const result = await loadActualEntry();
    expect(factoryReached).toBe(true);
    expect(result.error).toBeDefined();
    const button = assertIndependentFailure();
    expect(startSync).not.toHaveBeenCalled();
    expect(activeOwners).toBe(0);
    fireEvent.click(button);
    expect(close).toHaveBeenCalledOnce();
    assertNoRuntimeWrite();
  });

  it("cleans a failed first render and permits one explicit fresh mount without duplicate owners", async () => {
    failFirstRender = true;
    const result = await loadActualEntry();
    expect(result.error).toBeDefined();
    expect(factoryReached).toBe(true);
    const button = assertIndependentFailure();
    expect(startSync).toHaveBeenCalledOnce();
    expect(stopSync).toHaveBeenCalledOnce();
    expect(activeOwners).toBe(0); expect(activeShells).toBe(0);
    fireEvent.click(button);
    expect(close).toHaveBeenCalledOnce();
    failFirstRender = false;
    await mountAgain(document.querySelector<HTMLElement>("#app")!);
    expect(screen.getByRole("heading", { name: "Real entry committed its child" })).toBeDefined();
    expect(startSync).toHaveBeenCalledTimes(2);
    expect(activeOwners).toBe(1); expect(activeShells).toBe(1);
    await expect(main!.mount(document.querySelector<HTMLElement>("#app")!)).rejects.toThrow("already mounted");
    expect(activeOwners).toBe(1);
    assertNoRuntimeWrite();
  });

  it("keeps recovery and Close visible after ready when an actual child render fails", async () => {
    const result = await loadActualEntry();
    expect(result.error).toBeUndefined();
    expect(factoryReached).toBe(true);
    const state = document.querySelector<HTMLElement>('[data-testid="startup-state"]');
    expect(state?.dataset.phase).toBe("ready"); expect(state?.hidden).toBe(true);
    expect(activeOwners).toBe(1); expect(activeShells).toBe(1);
    await expect(main!.mount(document.querySelector<HTMLElement>("#app")!)).rejects.toThrow("already mounted");
    expect(startSync).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Trigger child render failure" }));
    await act(async () => { await Promise.resolve(); });
    // Regression gate: rejecting an already-fulfilled mount promise is not recovery.
    const button = assertIndependentFailure();
    expect(activeShells).toBe(0);
    expect(activeOwners).toBeGreaterThanOrEqual(0); expect(activeOwners).toBeLessThanOrEqual(1);
    expect(startSync).toHaveBeenCalledOnce();
    fireEvent.click(button);
    expect(close).toHaveBeenCalledOnce();
    assertNoRuntimeWrite();
    await act(async () => { main!.unmount(); });
    expect(activeOwners).toBe(0); expect(stopSync).toHaveBeenCalledOnce();
  });

  it.each(["create", "render"] as const)("cleans the real mount owner when %s throws synchronously", async failure => {
    synchronousFailure = failure;
    const result = await loadActualEntry();
    expect(result.error).toBeDefined();
    assertIndependentFailure();
    expect(startSync).toHaveBeenCalledOnce(); expect(stopSync).toHaveBeenCalledOnce();
    expect(activeOwners).toBe(0); expect(activeShells).toBe(0);
    expect(rootsCreated).toBe(failure === "create" ? 0 : 1);
    expect(rootsUnmounted).toBe(rootsCreated);
    assertNoRuntimeWrite();
  });

  it("reports one negative native readiness after a committed Tauri child fails and preserves bounded Close", async () => {
    const result = await loadActualEntry(true);
    expect(result.error).toBeUndefined();
    const first = invoke.mock.calls.filter(([command]) => command === "ui_ready");
    expect(first).toHaveLength(1);
    expect(first[0]?.[1]?.payload).toMatchObject({ startupStage: "ready", startupError: null, windowLabel: "main" });
    expect((first[0]?.[1]?.payload as { appChildCount: number }).appChildCount).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Trigger child render failure" }));
    await act(async () => { await Promise.resolve(); });
    const button = assertIndependentFailure();
    const reports = invoke.mock.calls.filter(([command]) => command === "ui_ready");
    expect(reports).toHaveLength(2);
    expect(reports[1]?.[1]?.payload).toMatchObject({ appChildCount: 0, startupStage: "renderer", windowLabel: "main" });
    expect((reports[1]?.[1]?.payload as { startupError: string }).startupError).toContain("fixture child failed after ready");
    fireEvent.click(button);
    expect(invoke).toHaveBeenCalledWith("window_chrome", { request: { action: "close" } });
    expect(close).toHaveBeenCalledOnce();
    expect(activeOwners).toBe(0); expect(rootsCreated).toBe(1); expect(rootsUnmounted).toBe(1);
    assertNoRuntimeWrite();
  });

  it("keeps an independent Task window's initial scale failure and recovery Close scoped to that window", async () => {
    currentWindowLabel = "task-" + "a".repeat(64);
    setTaskScale.mockRejectedValueOnce(new Error("fixture Task window scale failure"));
    const result = await loadActualEntry(true);
    expect(result.error).toBeDefined();
    const button = assertIndependentFailure();
    expect(setTaskScale).toHaveBeenCalledExactlyOnceWith(1.1);
    expect(setZoom).not.toHaveBeenCalled();
    expect(startSync).not.toHaveBeenCalled();
    const reports = invoke.mock.calls.filter(([command]) => command === "ui_ready");
    expect(reports).toHaveLength(1);
    expect(reports[0]?.[1]?.payload).toMatchObject({
      appChildCount: 0, startupStage: "zoom", windowLabel: currentWindowLabel,
      startupError: "Error: fixture Task window scale failure",
    });
    fireEvent.click(button);
    expect(invoke).toHaveBeenCalledWith("task_window_chrome", { request: { action: "close" } });
    expect(invoke.mock.calls.some(([command]) => command === "window_chrome")).toBe(false);
    expect(close).toHaveBeenCalledOnce();
    assertNoRuntimeWrite();
  });

  it("keeps native recovery and existing Close available when zoom fails before bridge installation", async () => {
    setZoom.mockRejectedValueOnce(new Error("fixture initial native zoom failure"));
    const result = await loadActualEntry(true);
    expect(result.error).toBeDefined();
    const button = assertIndependentFailure();
    const reports = invoke.mock.calls.filter(([command]) => command === "ui_ready");
    expect(reports).toHaveLength(1);
    expect(reports[0]?.[1]?.payload).toMatchObject({ appChildCount: 0, startupStage: "zoom", windowLabel: "main" });
    expect(startSync).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(invoke).toHaveBeenCalledWith("window_chrome", { request: { action: "close" } });
    expect(close).toHaveBeenCalledOnce();
    assertNoRuntimeWrite();
  });
});
