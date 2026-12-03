// @vitest-environment jsdom
import "./environment.js";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaskCoordinationOperatorInbox } from "../../../src/shared.js";
import { useTaskCoordinationHistory } from "../../../src/renderer/features/tasks/coordination-history.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { fixture } from "../../../../../tests/integration/task-registry-fixture.js";
import { deferred, QueryWrapper, setupTaskApi, writeCalls } from "./harness.js";

afterEach(() => { cleanup(); queryClient.clear(); vi.useRealTimers(); });

async function setupCoordination(count = 5, newestLimit = 2) {
  const api = setupTaskApi();
  const value = await fixture();
  const sender = value.registry.createTask({ title: "Sender", status: "running", agentId: "sender-agent", agentName: "Sender Agent" },
    "principal", value.workspace, "agent", "sender-transport");
  const recipient = value.registry.createTask({ title: "Recipient", status: "running", agentId: "recipient-agent", agentName: "Recipient Agent" },
    "principal", value.workspace, "agent", "recipient-transport");
  const store = value.registry.coordinationStore();
  let sent = 0;
  const send = () => store.send({
    sourceTaskId: sender.id, sourceSessionId: "sender-mailbox", sourceAgentId: "sender-agent",
    targetTaskId: recipient.id, kind: "request", content: `Coordination ${++sent}`,
    requiresAcknowledgement: true, idempotencyKey: `coordination-${sent}`,
  }, { principalId: "principal", workspaceRoot: value.workspace, sessionId: "sender-transport" });
  for (let index = 0; index < count; index += 1) send();
  const page = (id = recipient.id, before?: number, limit = before === undefined ? newestLimit : 50) =>
    value.registry.coordinationInbox(id, before, limit);
  api.api.getTaskCoordinationInbox.mockImplementation(async (id: string, before?: number, limit?: number) =>
    page(id, before, before === undefined ? newestLimit : limit));
  const mount = (active = true) => renderHook(
    ({ id, active }: { id: string; active: boolean }) => useTaskCoordinationHistory(id, { active }),
    { initialProps: { id: recipient.id, active }, wrapper: QueryWrapper },
  );
  return { ...value, ...api, recipient, sender, page, mount, send };
}

describe("real coordination inbox history", () => {
  it("retains 125 messages across pages, latest refreshes and remounts independently of the conversation", async () => {
    const f = await setupCoordination(125, 50);
    f.registry.addUserMessage(f.recipient.id, "Separate operator conversation");
    const conversation = f.registry.detail(f.recipient.id);
    const hook = f.mount();
    await waitFor(() => expect(hook.result.current.inbox?.messages).toHaveLength(50));
    expect(hook.result.current.canLoadOlder).toBe(true);
    await act(async () => { await hook.result.current.loadOlder(); });
    expect(f.api.getTaskCoordinationInbox).toHaveBeenLastCalledWith(f.recipient.id, 76, 50);
    expect(hook.result.current.inbox?.messages).toHaveLength(100);
    f.send();
    await act(async () => { await hook.result.current.refresh(); });
    await waitFor(() => expect(hook.result.current.inbox?.messages).toHaveLength(101));
    expect(hook.result.current.inbox?.nextBeforeSequence).toBe(26);
    await act(async () => { await hook.result.current.loadOlder(); });
    expect(hook.result.current.inbox?.messages.map(message => message.recipientSequence)).toEqual(
      Array.from({ length: 126 }, (_, index) => index + 1),
    );
    expect(hook.result.current.canLoadOlder).toBe(false);
    const messages = hook.result.current.inbox?.messages;
    hook.unmount();
    const reopened = f.mount(false);
    expect(reopened.result.current.inbox?.messages).toEqual(messages);
    expect(reopened.result.current.canLoadOlder).toBe(false);
    const after = f.registry.detail(f.recipient.id);
    expect(after.messages).toEqual(conversation.messages);
    expect(after.task.messageCount).toBe(conversation.task.messageCount);
    expect(after.task.unreadUserMessageCount).toBe(conversation.task.unreadUserMessageCount);
    expect(f.registry.coordinationInbox(f.recipient.id).unreadCount).toBe(126);
    expect(writeCalls(f.api)).toBe(0);
  });

  it("does not issue a first read or history read while the panel is inactive", async () => {
    const f = await setupCoordination();
    const hook = f.mount(false);
    await act(async () => { await hook.result.current.loadOlder(); await hook.result.current.refresh(); });
    expect(f.api.getTaskCoordinationInbox).not.toHaveBeenCalled();
    expect(hook.result.current.inbox).toBeNull();
    hook.rerender({ id: f.recipient.id, active: true });
    await waitFor(() => expect(hook.result.current.inbox?.messages).toHaveLength(2));
    expect(writeCalls(f.api)).toBe(0);
  });

  it("distinguishes a failed first read from empty history and coalesces explicit refreshes", async () => {
    const f = await setupCoordination();
    f.api.getTaskCoordinationInbox.mockRejectedValueOnce(new Error("Inbox unavailable"));
    const hook = f.mount();
    await waitFor(() => expect(hook.result.current.error).not.toBeNull());
    expect(hook.result.current.inbox).toBeNull();
    expect(hook.result.current.loading).toBe(false);
    const reply = deferred<TaskCoordinationOperatorInbox>();
    f.api.getTaskCoordinationInbox.mockImplementationOnce(() => reply.promise);
    let first!: Promise<void>; let second!: Promise<void>;
    act(() => { first = hook.result.current.refresh(); second = hook.result.current.refresh(); });
    await act(async () => { reply.resolve(f.page()); await Promise.all([first, second]); });
    await waitFor(() => expect(hook.result.current.inbox?.messages).toHaveLength(2));
    expect(f.api.getTaskCoordinationInbox).toHaveBeenCalledTimes(2);
    expect(hook.result.current.error).toBeNull();
    expect(writeCalls(f.api)).toBe(0);
  });

  it("keeps latest freshness separate from successful history reads after a latest refresh fails", async () => {
    const f = await setupCoordination();
    const hook = f.mount();
    await waitFor(() => expect(hook.result.current.inbox?.messages).toHaveLength(2));
    f.api.getTaskCoordinationInbox.mockRejectedValueOnce(new Error("Latest read unavailable"));
    await act(async () => { await hook.result.current.refresh(); });
    await waitFor(() => expect(hook.result.current.stale).toBe(true));
    expect(hook.result.current.inbox?.pendingCount).toBe(5);
    await act(async () => { await hook.result.current.loadOlder(); });
    expect(hook.result.current.inbox?.messages).toHaveLength(5);
    expect(hook.result.current.stale).toBe(true);
    expect(hook.result.current.olderError).toBeNull();
    await act(async () => { await hook.result.current.refresh(); });
    await waitFor(() => expect(hook.result.current.stale).toBe(false));
    expect(hook.result.current.inbox?.messages).toHaveLength(5);
    expect(writeCalls(f.api)).toBe(0);
  });

  it.each(["foreign task", "repeated cursor", "cross-page identity", "oversized page"] as const)(
    "retains accepted pages and the retry cursor after %s",
    async fault => {
      const f = await setupCoordination(125, 50);
      const hook = f.mount();
      await waitFor(() => expect(hook.result.current.inbox?.messages).toHaveLength(50));
      const trusted = hook.result.current.inbox!;
      const before = trusted.nextBeforeSequence!;
      const good = f.page(f.recipient.id, before);
      const bad = fault === "foreign task" ? { ...good, taskId: f.sender.id }
        : fault === "repeated cursor" ? { ...good, nextBeforeSequence: before, truncated: true }
        : fault === "oversized page" ? f.page(f.recipient.id, before, 100)
        : { ...good, messages: good.messages.map((message, index) =>
          index === 0 ? { ...message, id: trusted.messages[0]!.id } : message) };
      f.api.getTaskCoordinationInbox.mockResolvedValueOnce(bad);
      await act(async () => { await hook.result.current.loadOlder(); });
      expect(hook.result.current.inbox).toEqual(trusted);
      expect(hook.result.current.olderError).not.toBeNull();
      expect(hook.result.current.canLoadOlder).toBe(true);
      await act(async () => { await hook.result.current.loadOlder(); });
      expect(hook.result.current.inbox?.messages).toHaveLength(100);
      expect(hook.result.current.olderError).toBeNull();
      expect(writeCalls(f.api)).toBe(0);
    },
  );

  it("rejects an older latest snapshot without reverting retained counters", async () => {
    const f = await setupCoordination();
    const original = f.page();
    const newer = { ...original, generatedAt: new Date(Date.parse(original.generatedAt) + 1000).toISOString() };
    f.api.getTaskCoordinationInbox.mockResolvedValueOnce(newer);
    const hook = f.mount();
    await waitFor(() => expect(hook.result.current.inbox).toEqual(newer));
    f.api.getTaskCoordinationInbox.mockResolvedValueOnce({ ...original, pendingCount: 0, unreadCount: 0 });
    await act(async () => { await hook.result.current.refresh(); });
    await waitFor(() => expect(hook.result.current.stale).toBe(true));
    expect(hook.result.current.inbox).toEqual(newer);
    expect(writeCalls(f.api)).toBe(0);
  });

  it("ends an abandoned older read when a latest refresh supersedes it", async () => {
    const f = await setupCoordination();
    const hook = f.mount();
    await waitFor(() => expect(hook.result.current.inbox?.messages).toHaveLength(2));
    const old = deferred<TaskCoordinationOperatorInbox>();
    f.api.getTaskCoordinationInbox.mockImplementationOnce(() => old.promise);
    let loading!: Promise<void>;
    act(() => { loading = hook.result.current.loadOlder(); });
    let settled = false;
    void loading.then(() => { settled = true; });
    f.send();
    const newest = deferred<TaskCoordinationOperatorInbox>();
    f.api.getTaskCoordinationInbox.mockImplementationOnce(() => newest.promise);
    let refreshing!: Promise<void>; let ignoredOlder!: Promise<void>;
    act(() => {
      refreshing = hook.result.current.refresh();
      ignoredOlder = hook.result.current.loadOlder();
    });
    expect(f.api.getTaskCoordinationInbox).toHaveBeenCalledTimes(3);
    await act(async () => { newest.resolve(f.page()); await Promise.all([refreshing, ignoredOlder]); });
    await waitFor(() => expect(hook.result.current.inbox?.messages.at(-1)?.recipientSequence).toBe(6));
    expect(settled).toBe(true);
    const accepted = hook.result.current.inbox;
    await act(async () => { old.resolve(f.page(f.recipient.id, 4)); await loading; });
    expect(hook.result.current.inbox).toEqual(accepted);
    await act(async () => { await hook.result.current.loadOlder(); });
    expect(hook.result.current.inbox?.messages).toHaveLength(6);
    expect(writeCalls(f.api)).toBe(0);
  });

  it("does not adopt an old page after A to B to A, and settles it on navigation", async () => {
    const f = await setupCoordination();
    const hook = f.mount();
    await waitFor(() => expect(hook.result.current.inbox?.messages).toHaveLength(2));
    const latest = hook.result.current.inbox;
    const old = deferred<TaskCoordinationOperatorInbox>();
    f.api.getTaskCoordinationInbox.mockImplementationOnce(() => old.promise);
    let loading!: Promise<void>;
    act(() => { loading = hook.result.current.loadOlder(); });
    let settled = false; void loading.then(() => { settled = true; });
    hook.rerender({ id: f.sender.id, active: false });
    await act(async () => { await Promise.resolve(); });
    expect(settled).toBe(true);
    expect(hook.result.current.inbox).toBeNull();
    hook.rerender({ id: f.recipient.id, active: false });
    expect(hook.result.current.inbox).toEqual(latest);
    await act(async () => { old.resolve(f.page(f.recipient.id, 4)); await loading; });
    expect(hook.result.current.inbox).toEqual(latest);
    expect(writeCalls(f.api)).toBe(0);
  });

  it("clears retained history when a real runtime generation changes under the same task", async () => {
    const f = await setupCoordination();
    const hook = f.mount();
    await waitFor(() => expect(hook.result.current.inbox?.messages).toHaveLength(2));
    await act(async () => { await hook.result.current.loadOlder(); });
    expect(hook.result.current.inbox?.messages).toHaveLength(5);
    const fresh = deferred<TaskCoordinationOperatorInbox>();
    f.api.getTaskCoordinationInbox.mockImplementationOnce(() => fresh.promise);
    f.changeState({ credentialGeneration: f.state().credentialGeneration + 1 });
    await waitFor(() => expect(f.api.getTaskCoordinationInbox).toHaveBeenCalledTimes(3));
    expect(hook.result.current.inbox).toBeNull();
    await act(async () => { fresh.resolve(f.page()); });
    await waitFor(() => expect(hook.result.current.inbox?.messages).toHaveLength(2));
    expect(writeCalls(f.api)).toBe(0);
  });

  it("times out a history page, preserves its cursor, and discards the late response after retry", async () => {
    const f = await setupCoordination();
    const hook = f.mount();
    await waitFor(() => expect(hook.result.current.inbox?.messages).toHaveLength(2));
    const trusted = hook.result.current.inbox;
    const old = deferred<TaskCoordinationOperatorInbox>();
    f.api.getTaskCoordinationInbox.mockImplementationOnce(() => old.promise);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let loading!: Promise<void>;
    act(() => { loading = hook.result.current.loadOlder(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(hook.result.current.loadingOlder).toBe(false);
    expect(hook.result.current.olderError).not.toBeNull();
    expect(hook.result.current.inbox).toEqual(trusted);
    await act(async () => { await loading; await hook.result.current.loadOlder(); });
    const accepted = hook.result.current.inbox;
    expect(accepted?.messages).toHaveLength(5);
    await act(async () => { old.resolve(f.page()); });
    expect(hook.result.current.inbox).toEqual(accepted);
    expect(hook.result.current.olderError).toBeNull();
    expect(writeCalls(f.api)).toBe(0);
  });
});
