// @vitest-environment jsdom
import { act, renderHook, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
const runtime = vi.hoisted(() => {
  Object.defineProperty(window, "matchMedia", { writable: true, value: (query: string) => ({
    matches: false, media: query, onchange: null, addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
  }) });
  return { scope: "runtime-a", phase: "running", epoch: 0 };
});
vi.mock("../../../src/renderer/state/runtime-state.js", () => ({
  readRuntimeState: () => ({ phase: runtime.phase }),
  useRuntimeState: () => ({ phase: runtime.phase }),
  runtimeScope: () => runtime.scope,
  useRuntimeEpoch: () => runtime.epoch, readRuntimeEpoch: () => runtime.epoch,
}));
vi.mock("../../../src/renderer/features/developer/messages.js", () => ({
  useT: () => (key: string) => key,
}));
import { useDeveloperOperation } from "../../../src/renderer/features/developer/hooks.js";
import { pythonInput } from "../../../src/renderer/features/developer/models.js";

const capturedScope = JSON.stringify(["runtime-a", 0]);
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
afterEach(() => { cleanup(); runtime.scope = "runtime-a"; runtime.phase = "running"; runtime.epoch = 0; });
describe("developer event dispatch and lifetime", () => {
  it("does nothing on mount and keeps one submission locked across route unmount", async () => {
    const wait = deferred<string>();
    const dispatch = vi.fn(() => wait.promise);
    const accepted = vi.fn();
    const key = "once-" + crypto.randomUUID();
    const first = renderHook(() => useDeveloperOperation(capturedScope, key));
    expect(dispatch).not.toHaveBeenCalled();
    let pending!: Promise<void>;
    act(() => { pending = first.result.current.perform(dispatch, accepted); });
    expect(first.result.current.locked).toBe(true);
    first.unmount();
    const second = renderHook(() => useDeveloperOperation(capturedScope, key));
    expect(second.result.current.locked).toBe(true);
    await act(() => second.result.current.perform(dispatch, accepted));
    expect(dispatch).toHaveBeenCalledTimes(1);
    await act(async () => { wait.resolve("saved"); await pending; });
    expect(accepted).toHaveBeenCalledOnce();
    expect(accepted).toHaveBeenCalledWith("saved");
    expect(second.result.current.locked).toBe(false);
  });
  it("discards a late action response after workspace changes", async () => {
    const wait = deferred<string>(); const accepted = vi.fn();
    const hook = renderHook(() => useDeveloperOperation(capturedScope, "epoch-" + crypto.randomUUID()));
    let pending!: Promise<void>;
    act(() => { pending = hook.result.current.perform(() => wait.promise, accepted); });
    runtime.scope = "runtime-b";
    await act(async () => { wait.resolve("old"); await pending; });
    expect(accepted).not.toHaveBeenCalled();
  });
  it("discards a response after restart in the same workspace", async () => {
    const wait = deferred<string>(); const accepted = vi.fn();
    const hook = renderHook(() => useDeveloperOperation(capturedScope, "same-workspace-restart"));
    let pending!: Promise<void>;
    act(() => { pending = hook.result.current.perform(() => wait.promise, accepted); });
    runtime.epoch += 1;
    await act(async () => { wait.resolve("old runtime"); await pending; });
    expect(accepted).not.toHaveBeenCalled();
  });
  it("rejects an event targeting a scope that is already inactive", async () => {
    const dispatch = vi.fn();
    const hook = renderHook(() => useDeveloperOperation(capturedScope, "inactive"));
    runtime.scope = "runtime-b";
    await act(() => hook.result.current.perform(dispatch));
    expect(dispatch).not.toHaveBeenCalled();
    expect(hook.result.current.error).toBe("runtimeStopped");
  });
  it("does not retry a failed action on rerender or remount", async () => {
    const dispatch = vi.fn().mockRejectedValue(new Error("Transport response lost"));
    const first = renderHook(() => useDeveloperOperation(capturedScope, "uncertain"));
    await act(() => first.result.current.perform(dispatch));
    expect(first.result.current.error).toBe("Transport response lost");
    first.rerender(); first.unmount();
    const next = renderHook(() => useDeveloperOperation(capturedScope, "uncertain"));
    expect(next.result.current.error).toBe("Transport response lost");
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
  it("validates a draft within the event boundary before invoking the tool", async () => {
    const dispatch = vi.fn();
    const hook = renderHook(() => useDeveloperOperation(capturedScope, "invalid-python"));
    await act(() => hook.result.current.perform(async () => { const input = pythonInput("print(1)", "", "120xyz", ""); return dispatch(input); }));
    expect(dispatch).not.toHaveBeenCalled(); expect(hook.result.current.error).toBe("timeoutRange"); expect(hook.result.current.locked).toBe(false);
  });
});
