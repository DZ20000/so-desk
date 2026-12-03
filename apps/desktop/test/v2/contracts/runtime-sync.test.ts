// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopRuntimeState } from "../../../src/shared.js";

const bridge = vi.hoisted(() => ({
  getState: vi.fn<() => Promise<DesktopRuntimeState>>(),
  onStateChanged: vi.fn<(listener: (state: DesktopRuntimeState) => void) => () => void>(),
}));
vi.mock("../../../src/renderer/platform/bridge.js", () => ({ desktopApi: () => bridge }));
vi.mock("../../../src/renderer/state/ui-settings.js", () => ({
  readUiSettings: () => ({ saved: { refreshIntervalMs: 1_000 } }),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => { resolve = yes; });
  return { promise, resolve };
}
function state(root: string): DesktopRuntimeState {
  return { workspaceRoot: root, activeDesktopWorkspace: { id: root } } as DesktopRuntimeState;
}
let stop: (() => void) | undefined;
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  bridge.getState.mockReset();
  bridge.onStateChanged.mockReset().mockReturnValue(vi.fn());
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});
afterEach(() => { stop?.(); stop = undefined; vi.useRealTimers(); });

describe("runtime state read and lifetime fencing", () => {
  it("does not replace a newer pushed or operation-returned state with an older read", async () => {
    const runtime = await import("../../../src/renderer/state/runtime-state.js");
    const previous = state("workspace-a");
    const next = state("workspace-b");
    runtime.acceptRuntimeState(previous);
    const request = deferred<DesktopRuntimeState>();
    bridge.getState.mockReturnValueOnce(request.promise);
    const refreshing = runtime.refreshRuntimeState();
    runtime.acceptRuntimeState(next);
    request.resolve(previous);
    await refreshing;
    expect(runtime.readRuntimeState()).toBe(next);
  });

  it("does not let the first request overwrite a later completed refresh", async () => {
    const runtime = await import("../../../src/renderer/state/runtime-state.js");
    const oldRequest = deferred<DesktopRuntimeState>();
    const newRequest = deferred<DesktopRuntimeState>();
    bridge.getState.mockReturnValueOnce(oldRequest.promise).mockReturnValueOnce(newRequest.promise);
    const oldRefresh = runtime.refreshRuntimeState();
    const newRefresh = runtime.refreshRuntimeState();
    const latest = state("latest");
    newRequest.resolve(latest);
    await newRefresh;
    oldRequest.resolve(state("stale"));
    await oldRefresh;
    expect(runtime.readRuntimeState()).toBe(latest);
  });

  it("accepts the later requested read when overlapping reads complete in their original order", async () => {
    const runtime = await import("../../../src/renderer/state/runtime-state.js");
    const first = deferred<DesktopRuntimeState>();
    const second = deferred<DesktopRuntimeState>();
    bridge.getState.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const earlierRefresh = runtime.refreshRuntimeState();
    const laterRefresh = runtime.refreshRuntimeState();
    first.resolve(state("earlier"));
    await earlierRefresh;
    const latest = state("later");
    second.resolve(latest);
    await laterRefresh;
    expect(runtime.readRuntimeState()).toBe(latest);
  });

  it("ignores an initial read which completes after the owner was disposed", async () => {
    const runtime = await import("../../../src/renderer/state/runtime-state.js");
    const request = deferred<DesktopRuntimeState>();
    const unsubscribe = vi.fn();
    bridge.getState.mockReturnValueOnce(request.promise);
    bridge.onStateChanged.mockReturnValueOnce(unsubscribe);
    stop = runtime.startRuntimeStateSync();
    stop();
    stop = undefined;
    request.resolve(state("disposed"));
    await Promise.resolve();
    await Promise.resolve();
    expect(runtime.readRuntimeState()).toBeNull();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not rearm polling when cleanup happens during an awaited poll", async () => {
    const runtime = await import("../../../src/renderer/state/runtime-state.js");
    const initial = state("initial");
    const request = deferred<DesktopRuntimeState>();
    bridge.getState.mockResolvedValueOnce(initial).mockReturnValueOnce(request.promise);
    stop = runtime.startRuntimeStateSync();
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(bridge.getState).toHaveBeenCalledTimes(2);
    stop();
    stop = undefined;
    request.resolve(state("disposed-poll"));
    await Promise.resolve();
    await Promise.resolve();
    expect(runtime.readRuntimeState()).toBe(initial);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps only the replacement owner alive after a failed-mount retry", async () => {
    const runtime = await import("../../../src/renderer/state/runtime-state.js");
    const previousRead = deferred<DesktopRuntimeState>();
    const replacement = state("replacement");
    const unsubscribePrevious = vi.fn();
    const unsubscribeReplacement = vi.fn();
    bridge.getState.mockReturnValueOnce(previousRead.promise).mockResolvedValueOnce(replacement);
    bridge.onStateChanged.mockReturnValueOnce(unsubscribePrevious).mockReturnValueOnce(unsubscribeReplacement);
    const stopPrevious = runtime.startRuntimeStateSync();
    stopPrevious();
    stop = runtime.startRuntimeStateSync();
    await Promise.resolve();
    await Promise.resolve();
    previousRead.resolve(state("obsolete-owner"));
    await Promise.resolve();
    await Promise.resolve();
    expect(runtime.readRuntimeState()).toBe(replacement);
    expect(unsubscribePrevious).toHaveBeenCalledOnce();
    expect(unsubscribeReplacement).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
  });
});
