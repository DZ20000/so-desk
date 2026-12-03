// @vitest-environment jsdom
import "./environment.js";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { DesktopTaskDetail } from "../../../src/shared.js";
import { readFreshTaskDetail, taskDetailQueryKey, useTaskDetail } from "../../../src/renderer/features/tasks/queries.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { TaskDetailIntegrityError } from "../../../src/renderer/task-detail-integrity.js";
import { fixture } from "../../../../../tests/integration/task-registry-fixture.js";
import { QueryWrapper, deferred, detail, message, setupTaskApi, writeCalls } from "./harness.js";

afterEach(() => { cleanup(); queryClient.clear(); });
const body = (id: string, text: string) => detail(id, [message(id, 1, text, { role: "assistant" })]);
describe("actual task detail reads and identity", () => {
  it("validates a foreign task response through the actual query and preserves the last trusted detail", async () => {
    const f = setupTaskApi(); f.api.getTaskDetail.mockResolvedValueOnce(body("a", "trusted"));
    const hook = renderHook(() => useTaskDetail("a", { active: true }), { wrapper: QueryWrapper });
    await waitFor(() => expect(hook.result.current.detail?.messages[0]?.content).toBe("trusted"));
    f.api.getTaskDetail.mockResolvedValueOnce(body("b", "foreign"));
    await act(async () => { await hook.result.current.refresh(); });
    await waitFor(() => expect(hook.result.current.error).toContain("returned task id does not match"));
    expect(hook.result.current.detail?.task.id).toBe("a");
    expect(hook.result.current.detail?.messages[0]?.content).toBe("trusted");
    expect(f.api.getTaskDetail).toHaveBeenLastCalledWith("a", 300);
    expect(writeCalls(f.api)).toBe(0);
  });
  it("retains a loaded conversation when refreshing fails, instead of returning an empty successful view", async () => {
    const f = setupTaskApi(); f.api.getTaskDetail.mockResolvedValueOnce(body("a", "retained"));
    const hook = renderHook(() => useTaskDetail("a", { active: true }), { wrapper: QueryWrapper });
    await waitFor(() => expect(hook.result.current.detail?.messages[0]?.content).toBe("retained"));
    f.api.getTaskDetail.mockRejectedValueOnce(new Error("Transport failed"));
    await act(async () => { await hook.result.current.refresh(); });
    await waitFor(() => expect(hook.result.current.error).toBe("Transport failed"));
    expect(hook.result.current.detail?.messages[0]?.content).toBe("retained");
    expect(f.api.getTaskDetail).toHaveBeenCalledTimes(2);
    const retry = deferred<DesktopTaskDetail>();
    f.api.getTaskDetail.mockImplementationOnce(() => retry.promise);
    let refreshing!: Promise<void>;
    act(() => { refreshing = hook.result.current.refresh(); });
    expect(hook.result.current.detail?.messages[0]?.content).toBe("retained");
    await act(async () => { retry.resolve(body("a", "retained")); await refreshing; });
    await waitFor(() => expect(hook.result.current.error).toBeNull());
    expect(hook.result.current.detail?.messages[0]?.content).toBe("retained");
    expect(f.api.getTaskDetail).toHaveBeenCalledTimes(3);
    expect(writeCalls(f.api)).toBe(0);
  });
  it("never displays A's delayed response while B is selected", async () => {
    const f = setupTaskApi(); const a = deferred<DesktopTaskDetail>(); const b = deferred<DesktopTaskDetail>();
    f.api.getTaskDetail.mockImplementation(id => id === "a" ? a.promise : b.promise);
    const hook = renderHook(({ id }) => useTaskDetail(id, { active: true }), { initialProps: { id: "a" }, wrapper: QueryWrapper });
    await waitFor(() => expect(f.api.getTaskDetail).toHaveBeenCalledWith("a", 300));
    hook.rerender({ id: "b" });
    await waitFor(() => expect(f.api.getTaskDetail).toHaveBeenCalledWith("b", 300));
    await act(async () => { a.resolve(body("a", "old A")); });
    expect(hook.result.current.detail).toBeNull();
    await act(async () => { b.resolve(body("b", "current B")); });
    await waitFor(() => expect(hook.result.current.detail?.task.id).toBe("b"));
    expect(hook.result.current.detail?.messages[0]?.content).toBe("current B");
    expect(writeCalls(f.api)).toBe(0);
  });
  it("starts a current A read after A-to-B-to-A and cannot adopt the first abandoned A response", async () => {
    const f = setupTaskApi(); const firstA = deferred<DesktopTaskDetail>(); const secondA = deferred<DesktopTaskDetail>();
    let aReads = 0;
    f.api.getTaskDetail.mockImplementation(id => id === "a" ? (++aReads === 1 ? firstA.promise : secondA.promise) : Promise.resolve(body("b", "B")));
    const hook = renderHook(({ id }) => useTaskDetail(id, { active: true }), { initialProps: { id: "a" }, wrapper: QueryWrapper });
    await waitFor(() => expect(aReads).toBe(1));
    hook.rerender({ id: "b" });
    await waitFor(() => expect(hook.result.current.detail?.task.id).toBe("b"));
    hook.rerender({ id: "a" });
    await waitFor(() => expect(aReads).toBe(2));
    await act(async () => { secondA.resolve(body("a", "new A")); });
    await waitFor(() => expect(hook.result.current.detail?.messages[0]?.content).toBe("new A"));
    await act(async () => { firstA.resolve(body("a", "abandoned A")); });
    expect(hook.result.current.detail?.messages[0]?.content).toBe("new A");
  });
  it("makes no initial detail request for an inactive keep-mounted page", async () => {
    const f = setupTaskApi();
    renderHook(() => useTaskDetail("inactive", { active: false }), { wrapper: QueryWrapper });
    await act(async () => { await Promise.resolve(); });
    expect(f.api.getTaskDetail).not.toHaveBeenCalled();
    expect(writeCalls(f.api)).toBe(0);
  });
  it("does not expose a previous runtime generation's task detail under the same task ID", async () => {
    const f = setupTaskApi(); const old = deferred<DesktopTaskDetail>();
    f.api.getTaskDetail.mockImplementationOnce(() => old.promise).mockResolvedValue(body("same-id", "new runtime"));
    const hook = renderHook(() => useTaskDetail("same-id", { active: true }), { wrapper: QueryWrapper });
    await waitFor(() => expect(f.api.getTaskDetail).toHaveBeenCalledOnce());
    f.changeState({ credentialGeneration: f.state().credentialGeneration + 1 });
    await act(async () => { old.resolve(body("same-id", "old runtime")); });
    await waitFor(() => expect(hook.result.current.detail?.messages[0]?.content).toBe("new runtime"));
    expect(writeCalls(f.api)).toBe(0);
  });
  it("starts an explicit history review after cancelling a pre-existing poll and cannot be overwritten by it", async () => {
    const f = setupTaskApi(); const old = deferred<DesktopTaskDetail>();
    f.api.getTaskDetail.mockImplementationOnce(() => old.promise).mockResolvedValue(body("reviewed", "current history"));
    const hook = renderHook(() => useTaskDetail("reviewed", { active: true }), { wrapper: QueryWrapper });
    await waitFor(() => expect(f.api.getTaskDetail).toHaveBeenCalledOnce());
    let reviewed: DesktopTaskDetail | undefined;
    await act(async () => { reviewed = await readFreshTaskDetail("reviewed"); });
    expect(f.api.getTaskDetail).toHaveBeenCalledTimes(2);
    expect(reviewed?.messages[0]?.content).toBe("current history");
    await act(async () => { old.resolve(body("reviewed", "pre-send poll")); });
    await waitFor(() => expect(hook.result.current.detail?.messages[0]?.content).toBe("current history"));
    expect(writeCalls(f.api)).toBe(0);
  });


  it("accepts actual parallel registry steps and retains them when a later response duplicates an identity", async () => {
    const f = setupTaskApi();
    const { registry, workspace } = await fixture();
    const updatedAt = new Date().toISOString();
    const task = registry.createTask({
      title: "Parallel task plan", status: "running", agentId: "steps-agent",
      steps: [
        { id: "read", title: "Read source", status: "running", updatedAt },
        { id: "verify", title: "Verify behavior", status: "running", updatedAt },
      ],
    }, "chatgpt-web", workspace);
    const trusted = registry.detail(task.id);
    f.api.getTaskDetail.mockResolvedValueOnce(trusted);
    const hook = renderHook(() => useTaskDetail(task.id, { active: true }), { wrapper: QueryWrapper });
    await waitFor(() => expect(hook.result.current.detail?.task.steps).toEqual(trusted.task.steps));
    expect(hook.result.current.error).toBeNull();
    f.api.getTaskDetail.mockResolvedValueOnce({
      ...trusted, task: { ...trusted.task, steps: [trusted.task.steps[0]!, trusted.task.steps[0]!] },
    });
    await act(async () => { await hook.result.current.refresh(); });
    await waitFor(() => expect(hook.result.current.error).toContain("duplicated step"));
    expect(hook.result.current.detail).toEqual(trusted);
    expect(queryClient.getQueryState(taskDetailQueryKey(task.id))?.error).toBeInstanceOf(TaskDetailIntegrityError);
    expect(writeCalls(f.api)).toBe(0);
  });
});
