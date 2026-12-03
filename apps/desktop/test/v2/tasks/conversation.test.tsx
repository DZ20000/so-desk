// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { I18nProvider } from "@lingui/react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { DesktopTaskDetail } from "../../../src/shared.js";
import { Conversation } from "../../../src/renderer/features/tasks/Conversation.js";
import { taskMessages } from "../../../src/renderer/features/tasks/domain/index.js";
import { initializeTaskViewState } from "../../../src/renderer/features/tasks/ui-state.js";
import { activateLocale, i18n } from "../../../src/renderer/i18n/index.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { QueryWrapper, deferred, detail, message, setupTaskApi } from "../tasks-data/harness.js";

beforeAll(() => {
  // use-stick-to-bottom observes content size; JSDOM has no layout or ResizeObserver.
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= function scrollIntoView() {};
});
afterEach(() => { cleanup(); queryClient.clear(); window.localStorage.removeItem("sovereign.ui.task-inspector.v2"); initializeTaskViewState(); vi.restoreAllMocks(); });

function Providers({ children }: { readonly children: ReactNode }) {
  return <I18nProvider i18n={i18n}><QueryWrapper>{children}</QueryWrapper></I18nProvider>;
}

function agentMessage(taskId: string, sequence: number, content: string) {
  return message(taskId, sequence, content, { role: "assistant", agentId: "test-agent", agentName: "Test agent" });
}

function setup(taskId: string, initial: DesktopTaskDetail) {
  const fixture = setupTaskApi();
  let current = initial;
  fixture.api.getTaskDetail.mockImplementation(async () => current);
  const view = render(<Conversation taskId={taskId} active mode="full" />, { wrapper: Providers });
  return { ...fixture, view, setDetail: (next: DesktopTaskDetail) => { current = next; } };
}

const input = () => screen.getByTestId("message-input") as HTMLTextAreaElement;
const composer = () => screen.getByTestId("message-composer");

describe("the real task conversation", () => {
  it("renders exact message identity, raw operator text and only server-proven receipts", async () => {
    const taskId = "conversation-identity";
    const acknowledged = message(taskId, 1, "  keep  spacing\nliteral ", { acknowledgedAt: "2026-01-01T00:00:05.000Z" });
    const reply = agentMessage(taskId, 2, "Agent update [fixture] with plain text.");
    const pending = message(taskId, 3, "Second instruction");
    setup(taskId, detail(taskId, [acknowledged, reply, pending], "waiting-user"));
    await waitFor(() => expect(screen.getAllByTestId("task-message")).toHaveLength(3));
    expect(screen.getByTestId("task-conversation").dataset.taskId).toBe(taskId);
    expect(screen.getByTestId("message-list").dataset.taskId).toBe(taskId);
    const rows = screen.getAllByTestId("task-message");
    expect(rows.map((row) => [row.dataset.messageId, row.dataset.sequence, row.dataset.role])).toEqual([
      [acknowledged.id, "1", "user"], [reply.id, "2", "assistant"], [pending.id, "3", "user"],
    ]);
    expect(rows[1]!.dataset.agentId).toBe("test-agent");
    expect(rows[0]!.querySelector('[data-testid="message-body"]')!.textContent).toBe(acknowledged.content);
    expect(rows[1]!.querySelector('[data-testid="message-body"]')!.textContent).toBe(reply.content);
    expect(rows[1]!.querySelector('[data-testid="message-author"]')!.textContent).toBe("Test agent");
    const receipts = screen.getAllByTestId("message-receipt");
    expect(receipts[0]!.dataset.receipt).toBe("acknowledged");
    expect(receipts[0]!.dataset.acknowledgedAt).toBe("2026-01-01T00:00:05.000Z");
    expect(receipts[1]!.dataset.receipt).toBe("saved");
    expect(receipts[1]!.hasAttribute("data-acknowledged-at")).toBe(false);
    // A stored waiting-user status never hides an unacknowledged operator message; this one waited quietly for minutes.
    expect(screen.getByTestId("task-status-line").dataset.kind).toBe("not-acknowledged");
  });

  it("sends the captured task's draft once, honours Shift+Enter and composition, and clears only the sent draft", async () => {
    const taskId = "conversation-send";
    const { api, setDetail } = setup(taskId, detail(taskId, [agentMessage(taskId, 1, "Ready")]));
    await waitFor(() => expect(screen.getAllByTestId("task-message")).toHaveLength(1));
    fireEvent.change(input(), { target: { value: "  Please continue  " } });
    fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
    fireEvent.keyDown(input(), { key: "Enter", isComposing: true });
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
    const saved = detail(taskId, [agentMessage(taskId, 1, "Ready"), message(taskId, 2, "Please continue")]);
    const write = deferred<DesktopTaskDetail>();
    api.sendTaskUserMessage.mockReturnValue(write.promise);
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(api.sendTaskUserMessage).toHaveBeenCalledWith(taskId, "Please continue");
    await waitFor(() => expect(composer().dataset.sendState).toBe("submitting"));
    expect((screen.getByTestId("message-send") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(api.sendTaskUserMessage).toHaveBeenCalledTimes(1);
    setDetail(saved);
    await act(async () => { write.resolve(saved); await write.promise; });
    await waitFor(() => expect(composer().dataset.sendState).toBe("idle"));
    expect(input().value).toBe("");
    expect(taskMessages.get(taskId).send.phase).toBe("saved");
  });

  it("keeps an uncertain draft, blocks ordinary send, reviews history by reading only, and resends only on explicit request", async () => {
    const taskId = "conversation-uncertain";
    const { api, setDetail } = setup(taskId, detail(taskId, []));
    await waitFor(() => expect(screen.getByTestId("message-send")).toBeTruthy());
    await waitFor(() => expect(api.getTaskDetail).toHaveBeenCalled());
    fireEvent.change(input(), { target: { value: "Lost reply" } });
    api.sendTaskUserMessage.mockRejectedValueOnce(new Error("transport closed"));
    fireEvent.click(screen.getByTestId("message-send"));
    await waitFor(() => expect(composer().dataset.sendState).toBe("uncertain"));
    expect(screen.getByTestId("message-send-feedback").dataset.state).toBe("uncertain");
    expect(input().value).toBe("Lost reply");
    expect((screen.getByTestId("message-send") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(api.sendTaskUserMessage).toHaveBeenCalledTimes(1);

    setDetail(detail(taskId, [message(taskId, 1, "Lost reply")]));
    const readsBefore = api.getTaskDetail.mock.calls.length;
    fireEvent.click(screen.getByTestId("message-check-state"));
    await waitFor(() => expect(screen.getByTestId("message-send-again")).toBeTruthy());
    expect(api.getTaskDetail.mock.calls.length).toBeGreaterThan(readsBefore);
    expect(api.sendTaskUserMessage).toHaveBeenCalledTimes(1);
    expect(composer().dataset.sendState).toBe("uncertain");
    expect(input().value).toBe("Lost reply");
    await waitFor(() => expect(screen.getByTestId("task-message").dataset.candidate).toBe("true"));

    const resent = detail(taskId, [message(taskId, 1, "Lost reply"), message(taskId, 2, "Lost reply")]);
    api.sendTaskUserMessage.mockResolvedValueOnce(resent);
    setDetail(resent);
    fireEvent.click(screen.getByTestId("message-send-again"));
    await waitFor(() => expect(composer().dataset.sendState).toBe("idle"));
    expect(api.sendTaskUserMessage).toHaveBeenCalledTimes(2);
  });
  it("keeps the task acknowledgement count actionable without replacing individual saved receipts", async () => {
    const taskId = "conversation-pending-count";
    const oldest = message(taskId, 1, "First instruction", { createdAt: new Date(Date.now() - 1000).toISOString() });
    const latest = message(taskId, 2, "Second instruction", { createdAt: new Date().toISOString() });
    const { api } = setup(taskId, detail(taskId, [oldest, latest], "waiting-user"));
    await waitFor(() => expect(screen.getAllByTestId("message-receipt")).toHaveLength(2));
    const status = screen.getByTestId("task-status-line");
    expect(status.dataset.kind).toBe("pending");
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    for (const [locale, count, receipt] of [
      ["en", "2 awaiting acknowledgement", "Saved · waiting for Agent acknowledgement"],
      ["zh-CN", "2 条待确认", "已保存 · 等待 Agent 确认"],
    ] as const) {
      await act(async () => { activateLocale(locale); });
      const pending = within(status).getByRole("button", { name: count });
      expect(pending.textContent).toBe(count);
      expect(screen.getAllByTestId("message-receipt").map(item => item.textContent)).toEqual([receipt, receipt]);
      scroll.mockClear();
      fireEvent.click(pending);
      expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: "center" });
      expect((scroll.mock.contexts[0] as HTMLElement).dataset.messageId).toBe(oldest.id);
    }
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
    expect(api.acknowledgeTaskMessage).not.toHaveBeenCalled();
    expect(api.invokeTool).not.toHaveBeenCalled();
  });

  it.each([
    ["blocked", "Blocked", "Needs review before it can continue", "已阻塞", "需要查看后才能继续"],
    ["failed", "Failed", "Stays in Needs action until reviewed", "失败", "查看前会一直留在“需要处理”"],
  ] as const)("states %s once and retains the reason in both languages", async (status, enState, enReason, zhState, zhReason) => {
    const taskId = "conversation-status-" + status;
    setup(taskId, detail(taskId, [], status));
    await waitFor(() => expect(screen.getByTestId("task-status-line").dataset.kind).toBe(status));
    const line = screen.getByTestId("task-status-line");
    for (const [locale, state, reason] of [["en", enState, enReason], ["zh-CN", zhState, zhReason]] as const) {
      await act(async () => { activateLocale(locale); });
      expect(within(line).getByText(state)).toBeTruthy();
      expect(within(line).getByText(reason)).toBeTruthy();
      expect(line.textContent?.split(state)).toHaveLength(2);
    }
  });

});

describe("the Companion docked plan", () => {
  it("stays outside the stream, closes with Escape and returns focus to its trigger without touching the draft", async () => {
    const taskId = "conversation-sheet";
    const fixture = setupTaskApi();
    const withPlan = detail(taskId, []);
    fixture.api.getTaskDetail.mockResolvedValue({ ...withPlan, task: { ...withPlan.task, progress: { current: 1, total: 3, label: null },
      steps: [{ id: "a", title: "First", status: "running", updatedAt: "2026-01-01T00:00:00.000Z" }] } });
    render(<Conversation taskId={taskId} active mode="simple" />, { wrapper: Providers });
    const trigger = await screen.findByTestId("task-plan-open");
    fireEvent.change(input(), { target: { value: "Draft stays" } });
    fireEvent.click(trigger);
    const sheet = await screen.findByTestId("task-inspector");
    expect(sheet.closest('[data-testid="message-composer"]')).toBeNull();
    expect(sheet.closest(".tasks-stream-host")).toBeNull();
    expect(sheet.closest(".tasks-thread-footer")).not.toBeNull();
    expect(screen.getByTestId("message-composer")).toBeTruthy();
    fireEvent.keyDown(sheet, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("task-inspector")).toBeNull());
    expect(document.activeElement).toBe(screen.getByTestId("task-plan-open"));
    expect(input().value).toBe("Draft stays");
    expect(fixture.api.sendTaskUserMessage).not.toHaveBeenCalled();
  });
});
