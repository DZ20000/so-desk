// @vitest-environment jsdom
import "./environment.js";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopTaskDetail } from "../../../src/shared.js";
import { useConversationHistory } from "../../../src/renderer/features/tasks/history.js";
import { useTaskDetail } from "../../../src/renderer/features/tasks/queries.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { fixture } from "../../../../../tests/integration/task-registry-fixture.js";
import { QueryWrapper, deferred, setupTaskApi, writeCalls } from "./harness.js";

afterEach(() => { cleanup(); queryClient.clear(); vi.useRealTimers(); });

async function setupHistory(count = 5) {
  const api = setupTaskApi();
  const { registry, workspace } = await fixture();
  const task = registry.createTask({ title: "Conversation history", agentId: "history-agent" }, "chatgpt-web", workspace);
  for (let index = 1; index <= count; index += 1) registry.addUserMessage(task.id, `Instruction ${index}`);
  api.api.getTaskDetail.mockImplementation(async (id, limit, before) => registry.detail(id, limit, before));
  const latest = (limit = 2) => registry.detail(task.id, limit);
  const mount = (detail: DesktopTaskDetail = latest()) => renderHook(
    ({ id, current }: { id: string; current: DesktopTaskDetail | null }) => useConversationHistory(id, current),
    { initialProps: { id: task.id, current: detail as DesktopTaskDetail | null } },
  );
  return { ...api, registry, workspace, task, latest, mount };
}

describe("actual conversation history hook", () => {
  it("pages real retained messages backwards, keeps new window messages, and finishes without an empty probe", async () => {
    const f = await setupHistory(180);
    const hook = f.mount(f.latest(50));
    await act(async () => { await hook.result.current.loadOlder(); });
    expect(f.api.getTaskDetail).toHaveBeenLastCalledWith(f.task.id, 100, 132);
    expect(hook.result.current.messages).toHaveLength(150);
    f.registry.addUserMessage(f.task.id, "Arrived during paging");
    hook.rerender({ id: f.task.id, current: f.latest(50) });
    expect(hook.result.current.messages).toHaveLength(151);
    await act(async () => { await hook.result.current.loadOlder(); });
    expect(f.api.getTaskDetail).toHaveBeenLastCalledWith(f.task.id, 100, 32);
    const retained = f.registry.detail(f.task.id).messages;
    expect(hook.result.current.messages).toEqual(retained);
    expect(hook.result.current.canLoadOlder).toBe(false);
    expect(f.api.getTaskDetail).toHaveBeenCalledTimes(2);
    hook.unmount();
    const reopened = f.mount(f.latest(50));
    expect(reopened.result.current.messages).toEqual(retained);
    expect(reopened.result.current.canLoadOlder).toBe(false);
    expect(writeCalls(f.api)).toBe(0);
  });

  it("coalesces repeated load actions before React commits the loading state", async () => {
    const f = await setupHistory();
    const page = deferred<DesktopTaskDetail>();
    f.api.getTaskDetail.mockImplementation(() => page.promise);
    const hook = f.mount();
    let first!: Promise<void>; let second!: Promise<void>;
    act(() => { first = hook.result.current.loadOlder(); second = hook.result.current.loadOlder(); });
    const calls = f.api.getTaskDetail.mock.calls.length;
    await act(async () => {
      page.resolve(f.registry.detail(f.task.id, 100, f.latest().oldestMessageSequence!));
      await Promise.all([first, second]);
    });
    expect(calls).toBe(1);
    expect(hook.result.current.messages).toEqual(f.registry.detail(f.task.id).messages);
    expect(writeCalls(f.api)).toBe(0);
  });

  it("does not adopt an abandoned older page after A to B to A", async () => {
    const f = await setupHistory();
    const other = f.registry.createTask({ title: "Other task" }, "chatgpt-web", f.workspace);
    const page = deferred<DesktopTaskDetail>();
    f.api.getTaskDetail.mockImplementationOnce(() => page.promise);
    const latest = f.latest();
    const hook = f.mount(latest);
    let loading!: Promise<void>;
    act(() => { loading = hook.result.current.loadOlder(); });
    hook.rerender({ id: other.id, current: f.registry.detail(other.id) });
    await act(async () => { page.resolve(f.registry.detail(f.task.id, 100, latest.oldestMessageSequence!)); await loading; });
    expect(hook.result.current.messages).toEqual(f.registry.detail(other.id).messages);
    hook.rerender({ id: f.task.id, current: latest });
    expect(hook.result.current.messages).toEqual(latest.messages);
    expect(hook.result.current.loadingOlder).toBe(false);
    await act(async () => { await hook.result.current.loadOlder(); });
    expect(f.api.getTaskDetail).toHaveBeenCalledTimes(2);
    expect(hook.result.current.messages).toEqual(f.registry.detail(f.task.id).messages);
    expect(writeCalls(f.api)).toBe(0);
  });

  it("discards a pending page on unmount while allowing a fresh load after reopening", async () => {
    const f = await setupHistory();
    const page = deferred<DesktopTaskDetail>();
    f.api.getTaskDetail.mockImplementationOnce(() => page.promise);
    const latest = f.latest();
    const hook = f.mount(latest);
    let loading!: Promise<void>;
    act(() => { loading = hook.result.current.loadOlder(); });
    hook.unmount();
    let settled = false;
    void loading.then(() => { settled = true; });
    await act(async () => { await Promise.resolve(); });
    expect(settled).toBe(true);
    await act(async () => { page.resolve(f.registry.detail(f.task.id, 100, latest.oldestMessageSequence!)); await loading; });
    const reopened = f.mount(latest);
    expect(reopened.result.current.messages).toEqual(latest.messages);
    expect(reopened.result.current.loadingOlder).toBe(false);
    await act(async () => { await reopened.result.current.loadOlder(); });
    expect(f.api.getTaskDetail).toHaveBeenCalledTimes(2);
    expect(writeCalls(f.api)).toBe(0);
  });

  it("isolates loaded and in-flight history when the real runtime changes under the same task ID", async () => {
    const f = await setupHistory(180);
    f.api.getTaskDetail.mockImplementation(async (id, limit, before) => f.registry.detail(id, before === undefined ? 50 : limit, before));
    const hook = renderHook(() => {
      const current = useTaskDetail(f.task.id, { active: true });
      return useConversationHistory(f.task.id, current.detail);
    }, { wrapper: QueryWrapper });
    await waitFor(() => expect(hook.result.current.messages).toHaveLength(50));
    await act(async () => { await hook.result.current.loadOlder(); });
    expect(hook.result.current.messages).toHaveLength(150);
    const oldPage = deferred<DesktopTaskDetail>();
    f.api.getTaskDetail.mockImplementationOnce(() => oldPage.promise);
    let loading!: Promise<void>;
    act(() => { loading = hook.result.current.loadOlder(); });
    const newWindow = deferred<DesktopTaskDetail>();
    f.api.getTaskDetail.mockImplementationOnce(() => newWindow.promise);
    f.changeState({ credentialGeneration: f.state().credentialGeneration + 1 });
    await waitFor(() => expect(f.api.getTaskDetail).toHaveBeenCalledTimes(4));
    await act(async () => { oldPage.resolve(f.registry.detail(f.task.id, 100, 32)); await loading; });
    const whileNewRuntimeLoads = hook.result.current.messages;
    await act(async () => { newWindow.resolve(f.latest(50)); });
    await waitFor(() => expect(hook.result.current.messages.length).toBeGreaterThan(0));
    expect(whileNewRuntimeLoads).toHaveLength(0);
    expect(hook.result.current.messages).toEqual(f.latest(50).messages);
    expect(writeCalls(f.api)).toBe(0);
  });

  it.each(["ignored cursor", "empty page before completion"] as const)("retains trusted messages and retry when an older read returns %s", async (fault) => {
    const f = await setupHistory();
    const latest = f.latest();
    const bad = fault === "ignored cursor" ? latest
      : { ...latest, messages: [], oldestMessageSequence: null, newestMessageSequence: null };
    f.api.getTaskDetail.mockResolvedValueOnce(bad);
    const hook = f.mount(latest);
    await act(async () => { await hook.result.current.loadOlder(); });
    expect(hook.result.current.messages).toEqual(latest.messages);
    expect(hook.result.current.olderError).not.toBeNull();
    expect(hook.result.current.canLoadOlder).toBe(true);
    await act(async () => { await hook.result.current.loadOlder(); });
    expect(hook.result.current.messages).toEqual(f.registry.detail(f.task.id).messages);
    expect(hook.result.current.olderError).toBeNull();
    expect(writeCalls(f.api)).toBe(0);
  });

  it("rejects an individually valid page that reuses a current message ID at another sequence", async () => {
    const f = await setupHistory();
    const latest = f.latest();
    const older = f.registry.detail(f.task.id, 100, latest.oldestMessageSequence!);
    const conflicting = { ...older, messages: older.messages.map((message, index) => index === 0 ? { ...message, id: latest.messages[0]!.id } : message) };
    f.api.getTaskDetail.mockResolvedValueOnce(conflicting);
    const hook = f.mount(latest);
    await act(async () => { await hook.result.current.loadOlder(); });
    expect(hook.result.current.olderError).not.toBeNull();
    expect(hook.result.current.messages).toEqual(latest.messages);
    expect(hook.result.current.canLoadOlder).toBe(true);
    expect(writeCalls(f.api)).toBe(0);
  });

  it("preserves an acknowledgement seen in the latest window after that message scrolls into retained history", async () => {
    const f = await setupHistory();
    const latest = f.latest();
    const hook = f.mount(latest);
    await act(async () => { await hook.result.current.loadOlder(); });
    f.registry.heartbeat({ taskId: f.task.id, agentId: "history-agent", acknowledgeThroughSequence: 6 }, "chatgpt-web");
    hook.rerender({ id: f.task.id, current: f.latest() });
    expect(hook.result.current.messages.find(message => message.id === latest.messages[0]!.id)?.acknowledgedAt).toEqual(expect.any(String));
    f.registry.addUserMessage(f.task.id, "Next instruction");
    f.registry.addUserMessage(f.task.id, "Another instruction");
    hook.rerender({ id: f.task.id, current: f.latest() });
    await waitFor(() => expect(hook.result.current.messages.find(message => message.id === latest.messages[0]!.id)?.acknowledgedAt).toEqual(expect.any(String)));
    expect(hook.result.current.messages.map(message => message.id)).toEqual(f.registry.detail(f.task.id).messages.map(message => message.id));
    expect(writeCalls(f.api)).toBe(0);
  });

  it("refreshes older acknowledgements from the server without dropping bodies or newly arriving messages", async () => {
    const f = await setupHistory();
    const hook = f.mount();
    await act(async () => { await hook.result.current.loadOlder(); });
    const retained = hook.result.current.messages.map(({ id, content }) => ({ id, content }));
    f.registry.heartbeat({ taskId: f.task.id, agentId: "history-agent", acknowledgeThroughSequence: 6 }, "chatgpt-web");
    const syncing = deferred<DesktopTaskDetail>();
    f.api.getTaskDetail.mockImplementationOnce(() => syncing.promise);
    hook.rerender({ id: f.task.id, current: f.latest() });
    const beforeSync = hook.result.current.messages.map(({ id, content }) => ({ id, content }));
    f.registry.addUserMessage(f.task.id, "Arrived during acknowledgement refresh");
    hook.rerender({ id: f.task.id, current: f.latest() });
    await act(async () => { syncing.resolve(f.registry.detail(f.task.id, 100, 5)); });
    expect(beforeSync).toEqual(retained);
    await waitFor(() => expect(hook.result.current.messages).toEqual(f.registry.detail(f.task.id).messages));
    expect(f.api.getTaskDetail.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(hook.result.current.canLoadOlder).toBe(false);
    expect(writeCalls(f.api)).toBe(0);
  });

  it("keeps loaded bodies after acknowledgement refresh fails, rejects a corrupt receipt page, and retries", async () => {
    const f = await setupHistory(2);
    const hook = f.mount(f.latest(1));
    await act(async () => { await hook.result.current.loadOlder(); });
    const retained = hook.result.current.messages.map(({ id, content }) => ({ id, content }));
    f.registry.heartbeat({ taskId: f.task.id, agentId: "history-agent", acknowledgeThroughSequence: 3 }, "chatgpt-web");
    f.api.getTaskDetail.mockRejectedValueOnce(new Error("Acknowledgement refresh unavailable"));
    hook.rerender({ id: f.task.id, current: f.latest(1) });
    await waitFor(() => expect(hook.result.current.olderError).not.toBeNull());
    expect(hook.result.current.messages.map(({ id, content }) => ({ id, content }))).toEqual(retained);
    const valid = f.registry.detail(f.task.id, 100, 3);
    f.api.getTaskDetail.mockResolvedValueOnce({ ...valid, messages: valid.messages.map(message => ({ ...message, acknowledgedAt: null })) });
    await act(async () => { await hook.result.current.loadOlder(); });
    expect(hook.result.current.olderError).not.toBeNull();
    expect(hook.result.current.messages.map(({ id, content }) => ({ id, content }))).toEqual(retained);
    await act(async () => { await hook.result.current.loadOlder(); });
    await waitFor(() => expect(hook.result.current.messages).toEqual(f.registry.detail(f.task.id).messages));
    expect(hook.result.current.olderError).toBeNull();
    expect(hook.result.current.canLoadOlder).toBe(false);
    expect(writeCalls(f.api)).toBe(0);
  });

  it("ends a hung history read at its deadline and ignores its late result after a manual retry", async () => {
    const f = await setupHistory();
    const latest = f.latest();
    const oldPage = deferred<DesktopTaskDetail>();
    f.api.getTaskDetail.mockImplementationOnce(() => oldPage.promise);
    vi.useFakeTimers();
    const hook = f.mount(latest);
    let loading!: Promise<void>;
    act(() => { loading = hook.result.current.loadOlder(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(hook.result.current.loadingOlder).toBe(false);
    expect(hook.result.current.olderError).not.toBeNull();
    expect(hook.result.current.messages).toEqual(latest.messages);
    await act(async () => { await loading; await hook.result.current.loadOlder(); });
    const accepted = hook.result.current.messages;
    expect(accepted).toEqual(f.registry.detail(f.task.id).messages);
    expect(hook.result.current.olderError).toBeNull();
    await act(async () => { oldPage.resolve(latest); });
    expect(hook.result.current.messages).toEqual(accepted);
    expect(hook.result.current.olderError).toBeNull();
    expect(f.api.getTaskDetail).toHaveBeenCalledTimes(2);
    expect(writeCalls(f.api)).toBe(0);
  });

  it("cancels a pending older page when receipt synchronization supersedes it", async () => {
    const f = await setupHistory(180);
    const hook = f.mount(f.latest(50));
    await act(async () => { await hook.result.current.loadOlder(); });
    const retained = hook.result.current.messages.map(({ id, content }) => ({ id, content }));
    const obsolete = f.registry.detail(f.task.id, 100, 32);
    const oldPage = deferred<DesktopTaskDetail>();
    f.api.getTaskDetail.mockImplementationOnce(() => oldPage.promise);
    let loading!: Promise<void>;
    act(() => { loading = hook.result.current.loadOlder(); });
    let settled = false;
    void loading.then(() => { settled = true; });
    f.registry.heartbeat({ taskId: f.task.id, agentId: "history-agent", acknowledgeThroughSequence: 181 }, "chatgpt-web");
    const syncPage = deferred<DesktopTaskDetail>();
    f.api.getTaskDetail.mockImplementationOnce(() => syncPage.promise);
    hook.rerender({ id: f.task.id, current: f.latest(50) });
    await act(async () => { await Promise.resolve(); });
    expect(f.api.getTaskDetail).toHaveBeenCalledTimes(3);
    expect(settled).toBe(true);
    expect(hook.result.current.loadingOlder).toBe(true);
    const syncing = hook.result.current.loadOlder();
    await act(async () => { oldPage.resolve(obsolete); await loading; });
    expect(hook.result.current.messages.map(({ id, content }) => ({ id, content }))).toEqual(retained);
    await act(async () => { syncPage.resolve(f.registry.detail(f.task.id, 100, 132)); await syncing; });
    expect(hook.result.current.messages).toEqual(f.registry.detail(f.task.id, 150).messages);
    expect(hook.result.current.olderError).toBeNull();
    expect(writeCalls(f.api)).toBe(0);
  });

  it("retains accepted history when a newer window conflicts, and handles retry without a synchronous throw", async () => {
    const f = await setupHistory();
    const latest = f.latest();
    const hook = f.mount(latest);
    await act(async () => { await hook.result.current.loadOlder(); });
    const accepted = hook.result.current.messages;
    const corrupt = { ...latest, messages: latest.messages.map((message, index) =>
      index === 0 ? { ...message, id: accepted[1]!.id } : message) };
    hook.rerender({ id: f.task.id, current: corrupt });
    expect(hook.result.current.messages).toEqual(accepted);
    expect(hook.result.current.olderError).not.toBeNull();
    await act(async () => { await expect(hook.result.current.loadOlder()).resolves.toBeUndefined(); });
    expect(hook.result.current.messages).toEqual(accepted);
    hook.rerender({ id: f.task.id, current: latest });
    await act(async () => { await hook.result.current.loadOlder(); });
    expect(hook.result.current.olderError).toBeNull();
    expect(hook.result.current.messages).toEqual(accepted);
    expect(writeCalls(f.api)).toBe(0);
  });

  it("does not silently retry a failed receipt refresh when a new message changes the latest window", async () => {
    const f = await setupHistory();
    const hook = f.mount();
    await act(async () => { await hook.result.current.loadOlder(); });
    f.registry.heartbeat({ taskId: f.task.id, agentId: "history-agent", acknowledgeThroughSequence: 6 }, "chatgpt-web");
    f.api.getTaskDetail.mockRejectedValueOnce(new Error("Receipt read unavailable"));
    hook.rerender({ id: f.task.id, current: f.latest() });
    await waitFor(() => expect(hook.result.current.olderError).not.toBeNull());
    expect(f.api.getTaskDetail).toHaveBeenCalledTimes(2);
    f.registry.addUserMessage(f.task.id, "New message after failed receipt read");
    hook.rerender({ id: f.task.id, current: f.latest() });
    await act(async () => { await Promise.resolve(); });
    expect(f.api.getTaskDetail).toHaveBeenCalledTimes(2);
    expect(hook.result.current.olderError).not.toBeNull();
    await act(async () => { await hook.result.current.loadOlder(); });
    expect(hook.result.current.messages).toEqual(f.registry.detail(f.task.id).messages);
    expect(hook.result.current.olderError).toBeNull();
    expect(writeCalls(f.api)).toBe(0);
  });

  it("reports an incomplete bounded receipt scan without silently dropping the retained beginning", async () => {
    const f = await setupHistory(65);
    const hook = f.mount(f.latest(1));
    await act(async () => { await hook.result.current.loadOlder(); });
    const accepted = hook.result.current.messages.map(({ id, content }) => ({ id, content }));
    f.registry.heartbeat({ taskId: f.task.id, agentId: "history-agent", acknowledgeThroughSequence: 66 }, "chatgpt-web");
    // A valid page may be smaller than the requested limit because the wire response is byte bounded.
    f.api.getTaskDetail.mockImplementation(async (id, _limit, before) => f.registry.detail(id, 1, before));
    hook.rerender({ id: f.task.id, current: f.latest(1) });
    await waitFor(() => expect(hook.result.current.loadingOlder).toBe(false));
    expect(f.api.getTaskDetail).toHaveBeenCalledTimes(65);
    expect(hook.result.current.olderError).not.toBeNull();
    expect(hook.result.current.messages.map(({ id, content }) => ({ id, content }))).toEqual(accepted);
    f.api.getTaskDetail.mockImplementation(async (id, limit, before) => f.registry.detail(id, limit, before));
    await act(async () => { await hook.result.current.loadOlder(); });
    expect(hook.result.current.messages).toEqual(f.registry.detail(f.task.id).messages);
    expect(hook.result.current.olderError).toBeNull();
    expect(writeCalls(f.api)).toBe(0);
  });
});

it("pages merged origins with stable cursors and discards cached source messages immediately after restore", async () => {
  const f = setupTaskApi(), { registry, workspace } = await fixture();
  const target = registry.createTask({ title: "Main", status: "succeeded", agentId: "main-agent" }, "chatgpt-web", workspace);
  const source = registry.createTask({ title: "Source", status: "succeeded", agentId: "source-agent" }, "chatgpt-web", workspace);
  for (const task of [target, source]) for (let i = 0; i < 3; i++)
    registry.addAgentMessage(task.id, task.title + i, "assistant", task.agent.id!, undefined, "chatgpt-web");
  const preview = registry.organizeTasks({ mode: "preview", operation: "merge", projectId: target.projectId, taskIds: [source.id], targetTaskId: target.id });
  registry.organizeTasks({ mode: "apply", operation: "merge", projectId: target.projectId, tasks: [preview.items[0]!.ref], target: preview.items[1]!.ref });
  f.api.getTaskDetail.mockImplementation(async (id, limit, before) => registry.detail(id, limit, before));
  const latest = registry.detail(target.id, 2);
  const hook = renderHook(({ current }: { current: DesktopTaskDetail }) => useConversationHistory(target.id, current),
    { initialProps: { current: latest } });
  await act(async () => { await hook.result.current.loadOlder(); });
  expect(f.api.getTaskDetail).toHaveBeenCalledWith(target.id, 100, latest.messages[0]!.historyCursor);
  expect(hook.result.current.olderError).toBeNull();
  expect(hook.result.current.messages).toEqual(registry.detail(target.id).messages);
  expect(new Set(hook.result.current.messages.map(message => message.taskId))).toEqual(new Set([target.id, source.id]));
  registry.organizeTasks({ mode: "apply", operation: "restore", projectId: target.projectId,
    tasks: [{ taskId: source.id, expectedUpdatedAt: registry.requiredTask(source.id).updatedAt }] });
  const restored = registry.detail(target.id, 2);
  hook.rerender({ current: restored });
  expect(hook.result.current.messages).toEqual(restored.messages);
  expect(hook.result.current.messages.some(message => message.taskId === source.id)).toBe(false);
  expect(writeCalls(f.api)).toBe(0);
});
