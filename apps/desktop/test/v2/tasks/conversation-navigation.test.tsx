// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { I18nProvider } from "@lingui/react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { DesktopTaskDetail, DesktopTaskMessage } from "../../../src/shared.js";
import { Conversation } from "../../../src/renderer/features/tasks/Conversation.js";
import { MessageList } from "../../../src/renderer/features/tasks/MessageList.js";
import { useConversationHistory } from "../../../src/renderer/features/tasks/history.js";
import { markTaskSeen } from "../../../src/renderer/features/tasks/unread.js";
import { activateLocale, i18n } from "../../../src/renderer/i18n/index.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { QueryWrapper, deferred, detail, message, setupTaskApi, writeCalls } from "../tasks-data/harness.js";
import { runningExecution } from "../tasks-domain/fixtures.js";
import { statusLineModel } from "../../../src/renderer/features/tasks/status-line.js";

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= function scrollIntoView() {};
});
afterEach(() => { cleanup(); queryClient.clear(); vi.restoreAllMocks(); });

function Providers({ children }: { readonly children: ReactNode }) {
  return <I18nProvider i18n={i18n}><QueryWrapper>{children}</QueryWrapper></I18nProvider>;
}
function fixtureMessages(id: string, count: number): readonly DesktopTaskMessage[] {
  return Array.from({ length: count }, (_, index) => message(id, index + 1, index === 0 ? "Waiting instruction" : "Recorded activity", {
    role: index === 0 ? "user" : "assistant", createdAt: new Date().toISOString(),
    agentId: index === 0 ? null : "test-agent",
  }));
}
function windowOf(id: string, all: readonly DesktopTaskMessage[], limit = 300, before = Infinity): DesktopTaskDetail {
  const base = detail(id, all);
  const messages = all.filter((item) => item.sequence < before).slice(-limit);
  return { ...base, messages, messagesTruncated: messages.length < all.length,
    oldestMessageSequence: messages[0]?.sequence ?? null, newestMessageSequence: messages.at(-1)?.sequence ?? null };
}

describe("conversation status and pending navigation", () => {
  it.each([
    "queued", "planning", "running",
  ] as const)("shows observed execution while retaining the recorded %s state", async (state) => {
    const id = "live-state-" + state;
    const f = setupTaskApi();
    const base = detail(id, [], state);
    const current = { ...base, task: { ...base.task, execution: runningExecution(id, base.task.agent.id!) } };
    f.api.getTaskDetail.mockResolvedValue(current);
    render(<Conversation taskId={id} active mode="full" />, { wrapper: Providers });
    const status = await screen.findByTestId("task-status-line");
    await waitFor(() => expect(status.dataset.kind).toBe("live"));
    for (const [locale, expected] of [["en", "Working"], ["zh-CN", "正在工作"]] as const) {
      await act(async () => { activateLocale(locale); });
      expect(within(status).getByText(expected)).toBeTruthy();
    }
    expect(statusLineModel(current, null, Date.now()).recordedStatus).toBe(state);
    expect(writeCalls(f.api)).toBe(0);
  });
  it.each([
    ["online", "resumable"], ["stale", "stale"], ["unknown", "unconfirmed"],
  ] as const)("keeps %s presence without execution out of the live state", async (presence, kind) => {
    const id = "no-execution-" + presence, f = setupTaskApi(), base = detail(id);
    const current = { ...base, task: { ...base.task, agent: { ...base.task.agent, presence } } };
    f.api.getTaskDetail.mockResolvedValue(current);
    render(<Conversation taskId={id} active mode="full" />, { wrapper: Providers });
    await waitFor(() => expect(screen.getByTestId("task-status-line").dataset.kind).toBe(kind));
    expect(current.task.status).toBe("running");
    expect(writeCalls(f.api)).toBe(0);
  });

  it("finds a pending message outside the latest 300, shows loading, then locates the real row without writes", async () => {
    const id = "pending-before-latest-window";
    const all = fixtureMessages(id, 310);
    const f = setupTaskApi();
    const older = deferred<DesktopTaskDetail>();
    f.api.getTaskDetail.mockImplementation(async (_id, limit, before) => before === undefined ? windowOf(id, all, limit) : older.promise);
    render(<Conversation taskId={id} active mode="full" />, { wrapper: Providers });
    const show = await screen.findByTestId("show-pending-message");
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    expect(screen.getAllByTestId("task-message")).toHaveLength(300);
    fireEvent.click(show);
    await waitFor(() => expect(show.getAttribute("aria-busy")).toBe("true"));
    expect((show as HTMLButtonElement).disabled).toBe(true);
    expect(f.api.getTaskDetail).toHaveBeenLastCalledWith(id, 100, 11);
    await act(async () => { older.resolve(windowOf(id, all, 100, 11)); await older.promise; });
    await waitFor(() => expect(scroll).toHaveBeenCalledWith({ block: "center" }));
    expect((scroll.mock.contexts.at(-1) as HTMLElement).dataset.messageId).toBe(all[0]!.id);
    expect(screen.getAllByTestId("task-message")).toHaveLength(310);
    const reads = f.api.getTaskDetail.mock.calls.length;
    scroll.mockClear();
    fireEvent.click(screen.getByTestId("show-pending-message"));
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: "center" });
    expect(f.api.getTaskDetail).toHaveBeenCalledTimes(reads);
    expect(writeCalls(f.api)).toBe(0);
  });

  it("shows a failed pending lookup and succeeds only after the explicit retry", async () => {
    const id = "pending-read-retry";
    const all = fixtureMessages(id, 305);
    const f = setupTaskApi();
    let failed = false;
    f.api.getTaskDetail.mockImplementation(async (_id, limit, before) => {
      if (before !== undefined && !failed) { failed = true; throw new Error("fixture read failure"); }
      return windowOf(id, all, limit, before);
    });
    render(<Conversation taskId={id} active mode="full" />, { wrapper: Providers });
    fireEvent.click(await screen.findByTestId("show-pending-message"));
    const failure = await screen.findByTestId("pending-message-feedback");
    expect(failure.dataset.state).toBe("error");
    expect(screen.getAllByTestId("task-message")).toHaveLength(300);
    const reads = f.api.getTaskDetail.mock.calls.length;
    await act(async () => { await Promise.resolve(); });
    expect(f.api.getTaskDetail).toHaveBeenCalledTimes(reads);
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    fireEvent.click(screen.getByTestId("pending-message-retry"));
    await waitFor(() => expect(scroll).toHaveBeenCalledWith({ block: "center" }));
    expect((scroll.mock.contexts.at(-1) as HTMLElement).dataset.messageId).toBe(all[0]!.id);
    expect(screen.queryByTestId("pending-message-feedback")).toBeNull();
    expect(writeCalls(f.api)).toBe(0);
  });
});

describe("bounded pending history lookup", () => {
  it("stops after eight pages and continues from accepted history only when requested", async () => {
    const id = "pending-bounded-history";
    const all = fixtureMessages(id, 1105);
    const f = setupTaskApi();
    f.api.getTaskDetail.mockImplementation(async (_id, limit, before) => windowOf(id, all, limit, before));
    const hook = renderHook(() => useConversationHistory(id, windowOf(id, all, 5)));
    let first: unknown;
    await act(async () => { first = await hook.result.current.findPending(); });
    expect(first).toEqual({ kind: "more" });
    expect(f.api.getTaskDetail).toHaveBeenCalledTimes(8);
    expect(hook.result.current.messages).toHaveLength(805);
    expect(hook.result.current.messages[0]!.sequence).toBe(301);
    let second: unknown;
    await act(async () => { second = await hook.result.current.findPending(); });
    expect(second).toEqual({ kind: "found", messageId: all[0]!.id });
    expect(f.api.getTaskDetail).toHaveBeenCalledTimes(11);
    expect(hook.result.current.messages).toHaveLength(1105);
    expect(writeCalls(f.api)).toBe(0);
  });

  it("abandons a lookup when the selected conversation changes and ignores the old reply", async () => {
    const id = "pending-abandoned-a", other = "pending-abandoned-b";
    const all = fixtureMessages(id, 305), otherMessages = fixtureMessages(other, 2);
    const f = setupTaskApi();
    const older = deferred<DesktopTaskDetail>();
    f.api.getTaskDetail.mockReturnValue(older.promise);
    const hook = renderHook(({ taskId, current }) => useConversationHistory(taskId, current), {
      initialProps: { taskId: id, current: windowOf(id, all) },
    });
    let lookup!: ReturnType<typeof hook.result.current.findPending>;
    act(() => { lookup = hook.result.current.findPending(); });
    hook.rerender({ taskId: other, current: windowOf(other, otherMessages) });
    let result: unknown;
    await act(async () => { result = await lookup; });
    expect(result).toEqual({ kind: "cancelled" });
    await act(async () => { older.resolve(windowOf(id, all, 100, 6)); await older.promise; });
    expect(hook.result.current.messages).toEqual(otherMessages);
    expect(writeCalls(f.api)).toBe(0);
  });
});

describe("new-message divider identity", () => {
  it("stays before the same message after history prepend and polling, and resets on task change", async () => {
    setupTaskApi();
    const id = "divider-stable-id";
    const all = fixtureMessages(id, 15).map((item) => ({ ...item, role: "assistant" as const }));
    markTaskSeen(id, 12, 12);
    const props = { taskId: id, messages: all.slice(10, 14), messageCount: 14, loading: false, active: false,
      hasAgent: true, candidateIds: new Set<string>(), canLoadOlder: true, loadingOlder: false, olderError: null, onLoadOlder: () => {} };
    const view = render(<MessageList {...props} />, { wrapper: Providers });
    const before = () => screen.getByTestId("message-new-divider").getAttribute("data-before-message-id");
    await waitFor(() => expect(before()).toBe(all[12]!.id));
    view.rerender(<MessageList {...props} messages={all.slice(0, 14)} />);
    expect(before()).toBe(all[12]!.id);
    view.rerender(<MessageList {...props} messages={all} messageCount={15} />);
    expect(before()).toBe(all[12]!.id);
    const other = "divider-other";
    const next = fixtureMessages(other, 3).map((item) => ({ ...item, role: "assistant" as const }));
    markTaskSeen(other, 1, 1);
    view.rerender(<MessageList {...props} taskId={other} messages={next} messageCount={3} />);
    await waitFor(() => expect(before()).toBe(next[1]!.id));
  });
});
