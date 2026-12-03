// @vitest-environment jsdom
import "./environment.js";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useTaskWorkspace } from "../../../src/renderer/features/tasks/queries.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { QueryWrapper, deferred, page, setupTaskApi, writeCalls } from "./harness.js";

afterEach(() => { cleanup(); queryClient.clear(); });
describe("actual workspace query orchestration", () => {
  it("reads every page through the existing assembler, retries a changed revision from zero, and never performs work", async () => {
    const f = setupTaskApi();
    f.api.getTaskWorkspace
      .mockResolvedValueOnce(page(["old-a"], { offset: 0, nextOffset: 1, total: 2, revision: 1 }))
      .mockResolvedValueOnce(page(["old-b"], { offset: 1, total: 2, revision: 2 }))
      .mockResolvedValueOnce(page(["new-a"], { offset: 0, nextOffset: 1, total: 2, revision: 2 }))
      .mockResolvedValueOnce(page(["new-b"], { offset: 1, total: 2, revision: 2 }));
    const hook = renderHook(() => useTaskWorkspace(), { wrapper: QueryWrapper });
    await waitFor(() => expect(hook.result.current.snapshot?.revision).toBe(2));
    expect(hook.result.current.entries.map(entry => entry.task.id)).toEqual(["new-a", "new-b"]);
    expect(f.api.getTaskWorkspace.mock.calls).toEqual([[0, 64], [1, 64], [0, 64], [1, 64]]);
    expect(writeCalls(f.api)).toBe(0);
  });
  it("fails a malformed continuation without publishing a partial list and preserves the last complete snapshot", async () => {
    const f = setupTaskApi(); f.api.getTaskWorkspace.mockResolvedValueOnce(page(["trusted"]));
    const hook = renderHook(() => useTaskWorkspace(), { wrapper: QueryWrapper });
    await waitFor(() => expect(hook.result.current.entries[0]?.task.id).toBe("trusted"));
    f.api.getTaskWorkspace.mockResolvedValueOnce(page(["partial"], { nextOffset: 0, total: 2 }));
    await act(async () => { await hook.result.current.refresh(); });
    await waitFor(() => expect(hook.result.current.error).not.toBeNull());
    expect(hook.result.current.entries.map(entry => entry.task.id)).toEqual(["trusted"]);
    expect(hook.result.current.snapshot?.projects[0]?.tasks[0]?.id).toBe("trusted");
    expect(writeCalls(f.api)).toBe(0);
  });
  it("bounds revision restarts instead of endlessly polling a moving snapshot", async () => {
    const f = setupTaskApi(); let revision = 0;
    f.api.getTaskWorkspace.mockImplementation(async offset => offset === 0
      ? page(["a"], { offset: 0, nextOffset: 1, total: 2, revision: ++revision })
      : page(["b"], { offset: 1, total: 2, revision: revision + 1 }));
    const hook = renderHook(() => useTaskWorkspace(), { wrapper: QueryWrapper });
    await waitFor(() => expect(hook.result.current.error).toContain("changed repeatedly"));
    expect(f.api.getTaskWorkspace).toHaveBeenCalledTimes(6);
    expect(hook.result.current.snapshot).toBeNull();
    expect(hook.result.current.entries).toEqual([]);
    expect(writeCalls(f.api)).toBe(0);
  });
  it("does not publish an old runtime's in-flight list after credential generation changes", async () => {
    const f = setupTaskApi(); const old = deferred<ReturnType<typeof page>>();
    f.api.getTaskWorkspace.mockImplementationOnce(() => old.promise).mockResolvedValue(page(["new-runtime"]));
    const hook = renderHook(() => useTaskWorkspace(), { wrapper: QueryWrapper });
    await waitFor(() => expect(f.api.getTaskWorkspace).toHaveBeenCalledOnce());
    f.changeState({ credentialGeneration: f.state().credentialGeneration + 1 });
    await act(async () => { old.resolve(page(["old-runtime"])); });
    await waitFor(() => expect(hook.result.current.entries.map(entry => entry.task.id)).toEqual(["new-runtime"]));
    expect(writeCalls(f.api)).toBe(0);
  });
});
