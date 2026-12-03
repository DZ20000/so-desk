// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { I18nProvider } from "@lingui/react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessageList } from "../../../src/renderer/features/tasks/MessageList.js";
import { Conversation } from "../../../src/renderer/features/tasks/Conversation.js";
import type { DesktopTaskDetail } from "../../../src/shared.js";
import { activateLocale, i18n } from "../../../src/renderer/i18n/index.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { QueryWrapper, deferred, detail, message, setupTaskApi } from "../tasks-data/harness.js";

const observers = new Map<Element, ResizeObserverCallback>();
class LayoutObserver {
  readonly targets = new Set<Element>();
  constructor(readonly callback: ResizeObserverCallback) {}
  observe(target: Element) { this.targets.add(target); observers.set(target, this.callback); }
  unobserve(target: Element) { this.targets.delete(target); observers.delete(target); }
  disconnect() { for (const target of this.targets) observers.delete(target); this.targets.clear(); }
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  vi.stubGlobal("ResizeObserver", LayoutObserver);
  setupTaskApi();
});
afterEach(() => { cleanup(); queryClient.clear(); observers.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });
function Providers({ children }: { readonly children: ReactNode }) {
  return <I18nProvider i18n={i18n}><QueryWrapper>{children}</QueryWrapper></I18nProvider>;
}
const frame = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(80); }); };

function conversation(id: string, retainedPane = false) {
  const messages = [message(id, 1, "Earlier reply", { role: "assistant", agentId: "fixture-agent" })];
  const props = { taskId: id, messages, messageCount: 1, loading: false, active: true,
    hasAgent: true, candidateIds: new Set<string>(), canLoadOlder: false, loadingOlder: false,
    olderError: null, onLoadOlder: () => {} };
  const pane = (next: typeof props) => <div hidden={!next.active} inert={!next.active}><MessageList {...next} /></div>;
  const view = render(retainedPane ? pane(props) : <MessageList {...props} />, { wrapper: Providers });
  const show = (active: boolean, nextMessages = messages) => {
    view.rerender(pane({ ...props, active, messages: nextMessages, messageCount: nextMessages.length }));
  };
  return { ...layout(view), props, show };
}

function layout(view: ReturnType<typeof render>) {
  const region = view.container.querySelector<HTMLElement>('[data-region="conversation"]')!;
  const content = screen.getByTestId("message-list");
  let height = 900, top = 0, observedHeight: number | undefined;
  let scrollQueued = false;
  const hidden = () => region.closest("[hidden]") !== null;
  const positions: number[] = [];
  region.style.overflow = "auto";
  Object.defineProperties(region, {
    clientHeight: { configurable: true, get: () => hidden() ? 0 : 300 },
    scrollHeight: { configurable: true, get: () => hidden() ? 0 : height },
    scrollTop: { configurable: true, get: () => hidden() ? 0 : top, set: (value: number) => {
      // No CSS layout box: browsers report zero and ignore scrollTop writes.
      if (hidden()) return;
      const next = Math.max(0, Math.min(value, height - 300));
      if (next === top) return;
      top = next; positions.push(top);
      if (!scrollQueued) {
        scrollQueued = true;
        setTimeout(() => { scrollQueued = false; if (region.isConnected && !hidden()) fireEvent.scroll(region); }, 0);
      }
    } },
  });
  const resize = (nextHeight: number) => {
    height = nextHeight;
    const layoutHeight = hidden() ? 0 : height;
    if (layoutHeight === observedHeight) return;
    observedHeight = layoutHeight;
    const callback = observers.get(content);
    if (!callback) throw new Error("The real scrolling hook must observe the message content.");
    act(() => { callback([{ target: content, contentRect: new DOMRect(0, 0, 0, layoutHeight),
      borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [] }], {} as ResizeObserver); });
  };
  return { ...view, region, content, positions, resize };
}

describe("conversation automatic scrolling", () => {
  it.each([["full", false], ["simple", false], ["simple", true]] as const)("reveals the exact saved message after delayed history in %s mode (hidden: %s)", async (mode, hidden) => {
    const taskId = "scroll-sent-" + mode + hidden;
    const initial = detail(taskId, [message(taskId, 1, "Earlier reply", { role: "assistant", agentId: "fixture-agent" })]);
    const { api } = setupTaskApi();
    api.getTaskDetail.mockResolvedValue(initial);
    const pane = (active: boolean) => <div hidden={!active}><Conversation taskId={taskId} active={active} mode={mode} /></div>;
    const view = render(pane(true), { wrapper: Providers });
    await frame();
    const f = layout(view);
    f.resize(900); await frame();
    fireEvent.wheel(f.region, { deltaY: -500 });
    f.region.scrollTop = 120; await frame();
    const saved = detail(taskId, [...initial.messages, message(taskId, 2, "My new instruction")]);
    const history = deferred<DesktopTaskDetail>();
    api.getTaskDetail.mockReturnValue(history.promise);
    api.sendTaskUserMessage.mockResolvedValue(saved);
    fireEvent.change(screen.getByTestId("message-input"), { target: { value: "My new instruction" } });
    fireEvent.keyDown(screen.getByTestId("message-input"), { key: "Enter" });
    await frame();
    expect(api.sendTaskUserMessage).toHaveBeenCalledExactlyOnceWith(taskId, "My new instruction");
    expect(screen.getAllByTestId("task-message")).toHaveLength(1);
    // Reading can continue while the successful send's detail refresh is still pending.
    fireEvent.wheel(f.region, { deltaY: -500 });
    f.region.scrollTop = 120; await frame();
    if (hidden) { view.rerender(pane(false)); f.resize(900); await frame(); }
    await act(async () => { history.resolve(saved); await history.promise; });
    await frame();
    expect(screen.getAllByTestId("task-message").at(-1)?.dataset.messageId).toBe(saved.messages[1]!.id);
    f.resize(4100); await frame();
    if (hidden) {
      expect(f.region.scrollTop).toBe(0);
      view.rerender(pane(true)); f.resize(4100); await frame();
    }
    expect(f.region.scrollTop).toBe(3799);
    // An acknowledgement re-render must not act like another operator send.
    fireEvent.wheel(f.region, { deltaY: -500 });
    f.region.scrollTop = 120; await frame();
    const acknowledged = detail(taskId, saved.messages.map(item => item.role === "user"
      ? { ...item, acknowledgedAt: "2026-01-01T00:00:05.000Z" } : item));
    api.getTaskDetail.mockResolvedValue(acknowledged);
    await act(async () => { await queryClient.invalidateQueries(); });
    await frame();
    expect(f.region.scrollTop).toBe(120);
  });

  it("catches up directly after a background interval without playing intermediate scroll positions", async () => {
    const f = conversation("scroll-background");
    f.resize(900); await frame();
    expect(f.region.scrollTop).toBe(599);
    f.positions.length = 0;
    f.rerender(<MessageList {...f.props} active={false} />);
    const incoming = [...f.props.messages, message(f.props.taskId, 2, "A long reply received in the background", {
      role: "assistant", agentId: "fixture-agent",
    })];
    f.rerender(<MessageList {...f.props} active={false} messages={incoming} messageCount={2} />);
    f.resize(4100);
    // No animation frames run during the background interval. Returning should
    // resolve to the latest message directly, even after a large content change.
    f.rerender(<MessageList {...f.props} messages={incoming} messageCount={2} />);
    await frame();
    expect(f.region.scrollTop).toBe(3799);
    expect(f.positions.filter(position => position > 599 && position < 3799)).toEqual([]);
  });

  it("keeps the operator's reading position when a new reply arrives", async () => {
    const f = conversation("scroll-history");
    f.resize(900); await frame();
    fireEvent.wheel(f.region, { deltaY: -500 });
    f.region.scrollTop = 120;
    await frame();
    const incoming = [...f.props.messages, message(f.props.taskId, 2, "New reply while reading history", {
      role: "assistant", agentId: "fixture-agent",
    })];
    f.rerender(<MessageList {...f.props} messages={incoming} messageCount={2} />);
    f.resize(4100); await frame();
    expect(f.region.scrollTop).toBe(120);
    expect(screen.getByRole("status").textContent).toContain("1");
  });


  it("returns to the bottom from earlier history even when no new message has arrived", async () => {
    const f = conversation("scroll-history-return");
    f.resize(900); await frame();
    expect(screen.queryByRole("button", { name: "Back to bottom" })).toBeNull();
    fireEvent.wheel(f.region, { deltaY: -500 });
    f.region.scrollTop = 120; await frame();
    const jump = screen.getByRole("button", { name: "Back to bottom" });
    expect(f.region.scrollTop).toBe(120);
    act(() => { activateLocale("zh-CN"); });
    expect(screen.getByRole("button", { name: "返回底部" })).toBe(jump);
    fireEvent.click(jump);
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    expect(f.region.scrollHeight - f.region.clientHeight - f.region.scrollTop).toBeLessThanOrEqual(2);
    expect(screen.queryByRole("button", { name: "返回底部" })).toBeNull();
    act(() => { activateLocale("en"); });
  });

  it("resumes following the bottom after the retained pane has no layout box", async () => {
    const f = conversation("scroll-hidden-follow", true);
    f.resize(900); await frame();
    expect(f.region.scrollTop).toBe(599);
    f.show(false);
    expect(f.region.closest("[hidden][inert]")).not.toBeNull();
    f.resize(900); await frame();
    expect(f.region.clientHeight).toBe(0);
    expect(f.region.scrollHeight).toBe(0);
    const incoming = [...f.props.messages, message(f.props.taskId, 2, "A reply received while the pane is hidden", {
      role: "assistant", agentId: "fixture-agent",
    })];
    f.show(false, incoming); f.resize(4100); await frame();
    f.positions.length = 0;
    f.show(true, incoming); f.resize(4100); await frame();
    expect(screen.getByTestId("message-list")).toBe(f.content);
    expect(f.region.scrollTop).toBe(3799);
    expect(f.positions.filter(position => position > 599 && position < 3799)).toEqual([]);
  });

  it("retains the reading position when the same pane is hidden and shown", async () => {
    const f = conversation("scroll-hidden-reading", true);
    f.resize(900); await frame();
    fireEvent.wheel(f.region, { deltaY: -500 });
    f.region.scrollTop = 120; await frame();
    expect(f.region.scrollTop).toBe(120);
    f.show(false); f.resize(900); await frame();
    const incoming = [...f.props.messages, message(f.props.taskId, 2, "A reply while the retained reader is hidden", {
      role: "assistant", agentId: "fixture-agent",
    })];
    f.show(false, incoming); f.resize(4100); await frame();
    f.positions.length = 0;
    f.show(true, incoming); f.resize(4100); await frame();
    expect(screen.getByTestId("message-list")).toBe(f.content);
    expect(f.region.scrollTop).toBe(120);
    expect(f.positions.every(position => position === 120)).toBe(true);
  });
});
