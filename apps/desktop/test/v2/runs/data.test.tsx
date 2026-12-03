// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { DesktopRunRecord, DesktopRunSummary } from "../../../src/shared.js";
import { useRun, useRuns, cancelRunRequest } from "../../../src/renderer/state/runs.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { QueryWrapper, deferred, setupTaskApi } from "../tasks-data/harness.js";

function record(id: string, stdout = id): DesktopRunRecord {
  return { schemaVersion: "scr.run/v1", id, kind: "python", label: id, workspaceId: "test-workspace",
    state: "running", createdAt: "2026-01-01T00:00:00Z", startedAt: "2026-01-01T00:00:00Z",
    completedAt: null, exitCode: null, signal: null, durationMs: 0, outputTruncated: false,
    cancelRequested: false, metadata: {}, stdout, stderr: "" };
}
function summary(run: DesktopRunRecord): DesktopRunSummary {
  const { stdout, stderr, ...rest } = run;
  return { ...rest, stdoutBytes: stdout.length, stderrBytes: stderr.length };
}
function fixture() {
  const base = setupTaskApi();
  const api = { ...base.api,
    getRun: vi.fn(async (id: string) => record(id)),
    getRuns: vi.fn(async (_limit: number): Promise<readonly DesktopRunSummary[]> => []),
    cancelRun: vi.fn(async (id: string) => ({ ...record(id), cancelRequested: true })),
  };
  Object.defineProperty(window, "sovereign", { configurable: true, value: api });
  return { ...base, api };
}
afterEach(() => { cleanup(); queryClient.clear(); vi.useRealTimers(); });

it("rejects foreign run detail while retaining the selected run's last trustworthy output", async () => {
  const f = fixture(); f.api.getRun.mockResolvedValueOnce(record("a", "trusted A"));
  const hook = renderHook(() => { const q = useRun("a", { active: true }); return { data: q.data, error: q.error, refetch: q.refetch }; }, { wrapper: QueryWrapper });
  await waitFor(() => expect(hook.result.current.data?.stdout).toBe("trusted A"));
  f.api.getRun.mockResolvedValueOnce(record("b", "foreign B"));
  await act(async () => { await hook.result.current.refetch(); });
  await waitFor(() => expect(hook.result.current.error).toBeInstanceOf(Error));
  expect(hook.result.current.data?.id).toBe("a");
  expect(hook.result.current.data?.stdout).toBe("trusted A");
  expect(f.api.cancelRun).not.toHaveBeenCalled();
});
it("does not reuse an abandoned first read when returning A to B to A", async () => {
  const f = fixture(), old = deferred<DesktopRunRecord>(), current = deferred<DesktopRunRecord>();
  let readsA = 0;
  f.api.getRun.mockImplementation(id => id === "a" ? (++readsA === 1 ? old.promise : current.promise) : Promise.resolve(record(id)));
  const hook = renderHook(({ id }) => useRun(id, { active: true }), { initialProps: { id: "a" }, wrapper: QueryWrapper });
  await waitFor(() => expect(readsA).toBe(1));
  hook.rerender({ id: "b" });
  await waitFor(() => expect(hook.result.current.data?.id).toBe("b"));
  hook.rerender({ id: "a" });
  await waitFor(() => expect(readsA).toBe(2));
  await act(async () => { current.resolve(record("a", "current A")); });
  await waitFor(() => expect(hook.result.current.data?.stdout).toBe("current A"));
  await act(async () => { old.resolve(record("a", "abandoned A")); });
  expect(hook.result.current.data?.stdout).toBe("current A");
});
it("separates same-ID details and list data across real credential generations", async () => {
  const f = fixture(), pending = deferred<DesktopRunRecord>();
  f.api.getRun.mockResolvedValueOnce(record("same", "old runtime")).mockImplementationOnce(() => pending.promise);
  f.api.getRuns.mockResolvedValueOnce([summary(record("old"))]).mockResolvedValue([summary(record("new"))]);
  const hook = renderHook(() => ({ detail: useRun("same", { active: true }).data, list: useRuns({ active: true }).data }), { wrapper: QueryWrapper });
  await waitFor(() => expect(hook.result.current.detail?.stdout).toBe("old runtime"));
  await waitFor(() => expect(hook.result.current.list?.[0]?.id).toBe("old"));
  act(() => f.changeState({ credentialGeneration: f.state().credentialGeneration + 1 }));
  expect(hook.result.current.detail).toBeUndefined();
  expect(hook.result.current.list).toBeUndefined();
  await waitFor(() => expect(f.api.getRun).toHaveBeenCalledTimes(2));
  await act(async () => { pending.resolve(record("same", "new runtime")); });
  await waitFor(() => expect(hook.result.current.detail?.stdout).toBe("new runtime"));
  await waitFor(() => expect(hook.result.current.list?.[0]?.id).toBe("new"));
});
it("does not initially read either runs hook for an inactive retained page", async () => {
  const f = fixture();
  renderHook(() => ({ detail: useRun("a", { active: false }), list: useRuns({ active: false }) }), { wrapper: QueryWrapper });
  await act(async () => { await Promise.resolve(); });
  expect(f.api.getRun).not.toHaveBeenCalled(); expect(f.api.getRuns).not.toHaveBeenCalled();
});
it("bounds a stalled read and permits explicit retry without performing writes", async () => {
  const f = fixture(), pending = deferred<DesktopRunRecord>();
  f.api.getRun.mockImplementationOnce(() => pending.promise).mockResolvedValue(record("a", "retried"));
  vi.useFakeTimers();
  const hook = renderHook(() => { const q = useRun("a", { active: true }); return { data: q.data, error: q.error, refetch: q.refetch }; }, { wrapper: QueryWrapper });
  await act(async () => { await vi.advanceTimersByTimeAsync(10_010); });
  expect(hook.result.current.error).toBeInstanceOf(Error);
  expect(f.api.getRun).toHaveBeenCalledOnce();
  vi.useRealTimers();
  await act(async () => { await hook.result.current.refetch(); });
  await waitFor(() => expect(hook.result.current.data?.stdout).toBe("retried"));
  await act(async () => { pending.resolve(record("a", "late stale")); });
  expect(hook.result.current.data?.stdout).toBe("retried");
  expect(f.api.cancelRun).not.toHaveBeenCalled();
});
it("rejects a mismatched cancellation acknowledgement without replaying the write", async () => {
  const f = fixture();
  f.api.cancelRun.mockResolvedValueOnce({ ...record("b"), cancelRequested: true });
  await expect(cancelRunRequest("a")).rejects.toThrow();
  expect(f.api.cancelRun).toHaveBeenCalledExactlyOnceWith("a");
  expect(queryClient.getQueriesData({ queryKey: ["runs", "detail"] }).filter(([, data]) => data !== undefined)).toEqual([]);
});
it("never publishes an old cancellation acknowledgement into a replacement runtime", async () => {
  const f = fixture(), pending = deferred<DesktopRunRecord>();
  f.api.cancelRun.mockImplementationOnce(() => pending.promise);
  const operation = cancelRunRequest("same").catch(error => error);
  f.changeState({ credentialGeneration: f.state().credentialGeneration + 1 });
  const hook = renderHook(() => useRun("same", { active: true }), { wrapper: QueryWrapper });
  await waitFor(() => expect(hook.result.current.data?.cancelRequested).toBe(false));
  await act(async () => { pending.resolve({ ...record("same"), cancelRequested: true }); });
  expect(await operation).toBeInstanceOf(Error);
  expect(hook.result.current.data?.cancelRequested).toBe(false);
  expect(f.api.cancelRun).toHaveBeenCalledOnce();
});
it("a confirmed cancellation cannot be overwritten by an older pending read", async () => {
  const f = fixture(), old = deferred<DesktopRunRecord>();
  const cancelled = { ...record("a"), cancelRequested: true };
  f.api.getRun.mockImplementationOnce(() => old.promise).mockResolvedValue(cancelled);
  f.api.cancelRun.mockResolvedValueOnce(cancelled);
  const hook = renderHook(() => useRun("a", { active: true }), { wrapper: QueryWrapper });
  await waitFor(() => expect(f.api.getRun).toHaveBeenCalledOnce());
  await act(async () => { await cancelRunRequest("a"); });
  await waitFor(() => expect(hook.result.current.data?.cancelRequested).toBe(true));
  await act(async () => { old.resolve(record("a")); });
  expect(hook.result.current.data?.cancelRequested).toBe(true);
  expect(f.api.cancelRun).toHaveBeenCalledExactlyOnceWith("a");
});
