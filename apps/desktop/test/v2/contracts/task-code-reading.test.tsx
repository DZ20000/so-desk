// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

function Provider({ children }: { children: ReactNode }) {
  return <I18nProvider i18n={i18n}>{children}</I18nProvider>;
}
beforeEach(() => { activateLocale("en"); clipboard.copy.mockReset().mockResolvedValue(true); });
afterEach(cleanup);

it.each([
  ["LF", "中文 🙂 e\u0301\t  <tag>& **literal** \\t \\n  \n\n", "中文 🙂 e\u0301\t  <tag>& **literal** \\t \\n  \n\n"],
  // Preserve the Markdown parser's established code value: internal CRLF and one final LF.
  ["CRLF", "中文 🙂 e\u0301\r\n\t  <tag>& \\path\\file  \r\n", "中文 🙂 e\u0301\r\n\t  <tag>& \\path\\file  \n"],
  ["whitespace", "\t  \n  \n", "\t  \n  \n"],
])("copies the same literal code before and after wrapping (%s)", async (_label, body, code) => {
  const view = render(<AgentMarkdown text={"~~~powershell\n" + body + "~~~"} />, { wrapper: Provider });
  const pre = view.container.querySelector("pre")!;
  const block = view.container.querySelector<HTMLElement>(".tasks-md-pre")!;
  const wrap = screen.getByRole("button", { name: "Wrap" });
  expect(pre.textContent).toBe(code);
  expect(block.dataset.wrap).toBe("false");
  expect(wrap.getAttribute("aria-pressed")).toBe("false");
  expect(view.container.querySelector("tag,a,script,img")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
  await waitFor(() => expect(clipboard.copy).toHaveBeenNthCalledWith(1, code));
  fireEvent.click(wrap);
  expect(wrap.getAttribute("aria-pressed")).toBe("true");
  expect(block.dataset.wrap).toBe("true");
  expect(view.container.querySelector("pre")).toBe(pre);
  expect(pre.textContent).toBe(code);
  fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
  await waitFor(() => expect(clipboard.copy).toHaveBeenNthCalledWith(2, code));
  fireEvent.click(wrap);
  expect(block.dataset.wrap).toBe("false");
});

it("retains each code block's wrap choice while a streamed message grows, and copies the latest code", async () => {
  const prefix = "~~~shell\n";
  const first = "Get-Content E:\\项目\\" + "很长的路径🙂e\u0301".repeat(40);
  const last = first + "\nWrite-Output '<tag>& **literal**'";
  const second = "\n~~~\n\n~~~text\nsecond block\n~~~";
  const view = render(<div style={{ width: 328, zoom: 1.5 }}><AgentMarkdown text={prefix + first + second} /></div>, { wrapper: Provider });
  const blocks = [...view.container.querySelectorAll<HTMLElement>(".tasks-md-pre")];
  const wrap = within(blocks[0]!).getByRole("button", { name: "Wrap" });
  wrap.focus();
  fireEvent.keyDown(wrap, { key: "Enter", code: "Enter" });
  fireEvent.keyUp(wrap, { key: "Enter", code: "Enter" });
  await waitFor(() => expect(wrap.getAttribute("aria-pressed")).toBe("true"));
  expect(blocks[1]!.dataset.wrap).toBe("false");
  view.rerender(<div style={{ width: 328, zoom: 1.5 }}><AgentMarkdown text={prefix + last + second} /></div>);
  expect(view.container.querySelector(".tasks-md-pre")).toBe(blocks[0]);
  expect(wrap.getAttribute("aria-pressed")).toBe("true");
  expect(blocks[1]!.dataset.wrap).toBe("false");
  expect(blocks[0]!.querySelector("code")?.textContent).toBe(last + "\n");
  fireEvent.click(within(blocks[0]!).getByRole("button", { name: "Copy code" }));
  await waitFor(() => expect(clipboard.copy).toHaveBeenCalledExactlyOnceWith(last + "\n"));
  await act(async () => activateLocale("zh-CN"));
  expect(within(blocks[0]!).getByRole("button", { name: "换行" })).toBe(wrap);
  expect(wrap.getAttribute("aria-pressed")).toBe("true");
  expect(within(blocks[0]!).getByRole("button", { name: "复制代码" })).toBeDefined();
  expect(blocks[0]!.querySelector("code")?.textContent).toBe(last + "\n");
});
