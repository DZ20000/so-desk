// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@lingui/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const clipboard = vi.hoisted(() => ({ copy: vi.fn<() => Promise<boolean>>() }));
vi.mock("../../../src/renderer/platform/clipboard.js", () => ({ copyText: clipboard.copy }));
vi.hoisted(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({
    matches: false, media: "", addEventListener() {}, removeEventListener() {},
  }) });
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class {
    observe() {} unobserve() {} disconnect() {}
  } });
});
import { activateLocale, i18n } from "../../../src/renderer/i18n/index.js";
import { AgentMarkdown } from "../../../src/renderer/features/tasks/AgentMarkdown.js";
import { MessageItem } from "../../../src/renderer/features/tasks/MessageItem.js";
import { message } from "../tasks-domain/fixtures.js";

function Provider({ children }: { children: ReactNode }) {
  return <I18nProvider i18n={i18n}>{children}</I18nProvider>;
}
beforeEach(() => { activateLocale("en"); clipboard.copy.mockReset().mockResolvedValue(true); });
afterEach(() => { cleanup(); });

it("keeps raw agent markup and remote media inert while retaining readable prose", () => {
  const content = [
    "# Agent result", "", "Readable **strong** text.", "",
    '<img src="https://example.test/tracker" onerror="window.compromised=true">', "",
    '<iframe src="https://example.test/frame"></iframe>', "",
    '<script>window.compromised=true</script>', "",
    "![Remote image](https://example.test/image.png)", "",
    "[Documentation](https://example.test/docs)",
  ].join("\n");
  const view = render(<AgentMarkdown text={content} />, { wrapper: Provider });
  expect(screen.getByRole("heading", { name: "Agent result" })).toBeDefined();
  expect(view.container.querySelector("strong")?.textContent).toBe("strong");
  expect(view.container.querySelector("script,img,iframe,object,embed,a")).toBeNull();
  expect(view.container.querySelector("[onerror],[onload],[onclick]")).toBeNull();
  expect(view.container.textContent).toContain("Documentation");
  expect(view.container.textContent).toContain("https://example.test/docs");
  expect(clipboard.copy).not.toHaveBeenCalled();
});

it("copies a displayed link only after the actual explicit control is pressed", async () => {
  render(<AgentMarkdown text="[Documentation](https://example.test/docs#quick)" />, { wrapper: Provider });
  expect(document.querySelector("a[href]")).toBeNull();
  expect(clipboard.copy).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /copy link/i }));
  await waitFor(() => expect(clipboard.copy).toHaveBeenCalledExactlyOnceWith("https://example.test/docs#quick"));
});

it("copies code literally without treating its contents as markup or instructions", async () => {
  const code = '<button onclick="run()">literal 中文</button>\n';
  render(<AgentMarkdown text={"~~~html\n" + code + "~~~"} />, { wrapper: Provider });
  expect(document.querySelector("pre code")?.textContent).toBe(code);
  expect(document.querySelector('button[onclick]')).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /copy code/i }));
  await waitFor(() => expect(clipboard.copy).toHaveBeenCalledExactlyOnceWith(code));
});

it("updates memoized Markdown copy-control labels when switching the existing conversation to Chinese", async () => {
  render(<AgentMarkdown text="[Documentation](https://example.test/docs)" />, { wrapper: Provider });
  const control = screen.getByRole("button", { name: /copy link/i });
  await act(async () => { activateLocale("zh-CN"); });
  expect(screen.queryByRole("button", { name: /copy link/i })).toBeNull();
  expect(screen.getByRole("button", { name: /复制/ })).toBe(control);
  fireEvent.click(control);
  await waitFor(() => expect(clipboard.copy).toHaveBeenCalledExactlyOnceWith("https://example.test/docs"));
});

it.each(["user", "system"] as const)("preserves literal %s content through localization", async role => {
  const content = '  中文 <b>literal</b>\n[not a link](https://example.test/)  ';
  const record = message("a", 1, content, { role });
  const view = render(<MessageItem message={record} continued={false} announceReceipt hasAgent candidate={false} />, { wrapper: Provider });
  const body = screen.getByTestId("message-body");
  expect(body.textContent).toBe(content);
  expect(body.querySelector("b,a")).toBeNull();
  await act(async () => { activateLocale("zh-CN"); });
  expect(screen.getByTestId("message-body")).toBe(body);
  expect(body.textContent).toBe(content);
  expect(view.container.querySelectorAll('[data-testid="task-message"]')).toHaveLength(1);
});

it("changes the visible saved receipt only when the same message obtains an explicit acknowledgement", () => {
  const saved = message("a", 1, "Operator instruction");
  const props = { continued: false, announceReceipt: true, hasAgent: true, candidate: false };
  const view = render(<MessageItem {...props} message={saved} />, { wrapper: Provider });
  const row = screen.getByTestId("task-message");
  const body = screen.getByTestId("message-body");
  const receipt = screen.getByTestId("message-receipt");
  expect(receipt.dataset.receipt).toBe("saved");
  expect(receipt.hasAttribute("data-acknowledged-at")).toBe(false);
  expect(receipt.textContent).not.toMatch(/replied|read by|已回复|已读/i);
  const at = "2026-01-01T00:00:05.000Z";
  view.rerender(<MessageItem {...props} message={{ ...saved, acknowledgedAt: at }} />);
  expect(screen.getByTestId("task-message")).toBe(row);
  expect(screen.getByTestId("message-body")).toBe(body);
  expect(body.textContent).toBe(saved.content);
  expect(screen.getByTestId("message-receipt").dataset.receipt).toBe("acknowledged");
  expect(screen.getByTestId("message-receipt").dataset.acknowledgedAt).toBe(at);
  expect(screen.queryByText(/actual agent reply/i)).toBeNull();
});

it("keeps ordinary pasted lines separate and recognizes a bare URL without duplicating its address", async () => {
  const view = render(<AgentMarkdown text={"第一行\n第二行\nhttps://example.test/docs?view=compact。"} />, { wrapper: Provider });
  expect(view.container.querySelectorAll("br")).toHaveLength(2);
  expect(view.container.querySelector(".tasks-md-link-label")?.textContent).toBe("https://example.test/docs?view=compact");
  expect(view.container.querySelector(".tasks-md-address")).toBeNull();
  expect(view.container.textContent).toContain("。");
  expect(view.container.querySelector("a[href]")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /copy link/i }));
  await waitFor(() => expect(clipboard.copy).toHaveBeenCalledExactlyOnceWith("https://example.test/docs?view=compact"));
});

it("keeps URL punctuation balanced and does not turn code or raw HTML into links", () => {
  const view = render(<AgentMarkdown text={[
    "https://example.test/docs_(stable).",
    "",
    "`https://example.test/inline`",
    "",
    "~~~sh", "echo https://example.test/code", "~~~",
    "",
    '<img src="https://example.test/raw">',
  ].join("\n")} />, { wrapper: Provider });
  expect(view.container.querySelectorAll(".tasks-md-link")).toHaveLength(1);
  expect(view.container.querySelector(".tasks-md-link-label")?.textContent).toBe("https://example.test/docs_(stable)");
  expect(view.container.querySelector("pre code")?.textContent).toBe("echo https://example.test/code\n");
  expect(view.container.querySelector(".tasks-md-code-head")?.textContent).toContain("sh");
  expect(view.container.querySelector("pre")?.tabIndex).toBe(0);
  expect(view.container.querySelector("img,a,script")).toBeNull();
});
