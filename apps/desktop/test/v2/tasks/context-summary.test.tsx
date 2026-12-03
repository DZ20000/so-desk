// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { I18nProvider } from "@lingui/react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef, type ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { DesktopTaskContextSummary } from "../../../src/shared.js";
import { MessageList, type MessageListHandle } from "../../../src/renderer/features/tasks/MessageList.js";
import { i18n } from "../../../src/renderer/i18n/index.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { QueryWrapper, message, setupTaskApi } from "../tasks-data/harness.js";

beforeAll(() => { globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver; });
afterEach(() => { cleanup(); queryClient.clear(); vi.restoreAllMocks(); });
function Providers({ children }: { readonly children: ReactNode }) {
  return <I18nProvider i18n={i18n}><QueryWrapper>{children}</QueryWrapper></I18nProvider>;
}
const summary: DesktopTaskContextSummary = {
  id: "summary", taskId: "summary-task", fromSequence: 1, throughSequence: 3,
  startedAt: "2026-11-29T10:00:00Z", endedAt: "2026-11-29T11:00:00Z", activeDurationMs: 3600000,
  content: "The entire stage summary stays visible.", createdAt: "2026-11-29T11:01:00Z",
};
const original = (sequence: number) => message(summary.taskId, sequence, `Original ${sequence}`, { role: "assistant", agentId: "agent" });
function mount(summaries = [summary], loaded = [original(3), message(summary.taskId, 4, "My latest instruction")]) {
  const fixture = setupTaskApi();
  const ref = createRef<MessageListHandle>();
  render(<MessageList ref={ref} taskId={summary.taskId} messages={loaded} contextSummaries={summaries} messageCount={4}
    loading={false} active hasAgent candidateIds={new Set()} canLoadOlder={false} loadingOlder={false} olderError={null} onLoadOlder={() => {}} />, { wrapper: Providers });
  return { ...fixture, ref };
}

describe("stage summary originals in the real message list", () => {
  it("keeps summary and latest user visible, expands archive pages in place and collapses again", async () => {
    const { api } = mount();
    api.invokeTool.mockResolvedValueOnce({ taskId: summary.taskId, summaryId: summary.id, messages: [original(1)], nextAfterSequence: 1 })
      .mockResolvedValueOnce({ taskId: summary.taskId, summaryId: summary.id, messages: [original(2), original(3)], nextAfterSequence: null });
    expect(screen.getByText(summary.content)).toBeTruthy();
    expect(screen.getByText("My latest instruction")).toBeTruthy();
    expect(screen.queryByText("Original 3")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /View originals/ }));
    await waitFor(() => expect(screen.getByText("Original 1")).toBeTruthy());
    expect(screen.getAllByTestId("task-message").map(row => row.dataset.sequence)).toEqual(["1", "2", "3", "4"]);
    expect(api.invokeTool).toHaveBeenLastCalledWith("tasks.get", { taskId: summary.taskId, summaryId: summary.id, afterSequence: 1, messageLimit: 100 });
    fireEvent.click(screen.getByRole("button", { name: /Collapse originals/ }));
    expect(screen.queryByText("Original 1")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /View originals/ }));
    expect(screen.getByText("Original 1")).toBeTruthy();
    expect(api.invokeTool).toHaveBeenCalledTimes(2);
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
  });
  it("reuses a complete loaded range without an archive call", () => {
    const { api } = mount([summary], [original(1), original(2), original(3)]);
    fireEvent.click(screen.getByRole("button", { name: /View originals/ }));
    expect(screen.getByText("Original 1")).toBeTruthy();
    expect(api.invokeTool).not.toHaveBeenCalled();
  });
  it("opens a folded loaded message when pending-message navigation targets it", async () => {
    Element.prototype.scrollIntoView ??= function () {};
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    const { ref } = mount([summary], [original(1), original(2), original(3)]);
    act(() => { expect(ref.current?.scrollToMessage(original(2).id)).toBe(true); });
    await waitFor(() => expect(screen.getByText("Original 2")).toBeTruthy());
    expect(scroll).toHaveBeenCalledWith({ block: "center" });
    expect((scroll.mock.contexts.at(-1) as HTMLElement).dataset.messageId).toBe(original(2).id);
  });
  it("offers a read-only retry after archive failure and preserves loaded originals", async () => {
    const { api } = mount();
    api.invokeTool.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: /View originals/ }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByText("Original 3")).toBeTruthy();
    api.invokeTool.mockResolvedValueOnce({ taskId: summary.taskId, summaryId: summary.id, messages: [original(1), original(2)], nextAfterSequence: null });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByText("Original 1")).toBeTruthy());
  });
  it("does not hide messages or offer an originals switch for a timestamp-only summary", () => {
    const { api } = mount([{ ...summary, fromSequence: null, throughSequence: null }]);
    expect(screen.getByText("Original 3")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /View originals/ })).toBeNull();
    expect(api.invokeTool).not.toHaveBeenCalled();
  });
});
