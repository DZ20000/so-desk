// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@lingui/react";
import { useRef, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DesktopTaskAttachmentInspection, DesktopTaskAttachmentReference, DesktopTaskUserMessageWithAttachmentsInput } from "../../../src/shared.js";

vi.mock("../../../src/renderer/features/tasks/write-effects.js", () => ({ afterTaskWrite: vi.fn() }));
vi.hoisted(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({
    matches: false, media: "", addEventListener() {}, removeEventListener() {},
  }) });
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class {
    observe() {} unobserve() {} disconnect() {}
  } });
});
import { activateLocale, i18n } from "../../../src/renderer/i18n/index.js";
import { Composer } from "../../../src/renderer/features/tasks/Composer.js";
import { MessageItem } from "../../../src/renderer/features/tasks/MessageItem.js";
import { taskMessages } from "../../../src/renderer/features/tasks/domain/index.js";
import { deferred, detail, message } from "../tasks-domain/fixtures.js";

function Provider({ children }: { children: ReactNode }) { return <I18nProvider i18n={i18n}>{children}</I18nProvider>; }
let sequence = 0;
const reference = (taskId: string, source: DesktopTaskAttachmentReference["source"] = "file"): DesktopTaskAttachmentReference => ({
  id: taskId + "-reference", taskId, name: "layout-review.png", path: "assets/layout-review.png", source,
  scope: "workspace", mediaType: "image/png", sizeBytes: 42, modifiedAt: "2026-01-01T00:00:00.000Z",
});
function apiFor(ref: DesktopTaskAttachmentReference) {
  const api = {
    getTaskAttachmentCapabilities: vi.fn(async () => ({ schemaVersion: "scr.task-attachments/v1" as const, maxAttachments: 8, maxClipboardImageBytes: 6291456 })),
    chooseTaskAttachments: vi.fn(async () => ({ kind: "files" as const, attachments: [ref] })),
    pasteTaskAttachments: vi.fn(async () => ({ kind: "clipboard-image" as const, attachments: [ref] })),
    inspectTaskAttachments: vi.fn(async (): Promise<readonly DesktopTaskAttachmentInspection[]> => [{ reference: ref, state: "available" }]),
    sendTaskUserMessage: vi.fn(async (id: string, text: string) => detail(id, [message(id, 1, text)])),
    sendTaskUserMessageWithAttachments: vi.fn(async (input: DesktopTaskUserMessageWithAttachmentsInput) =>
      detail(input.taskId, [message(input.taskId, 1, input.content, { attachments: [ref], requestId: input.requestId })])),
  };
  Object.defineProperty(window, "sovereign", { configurable: true, value: api });
  return api;
}
function Fixture({ taskId, onSaved = () => {} }: { taskId: string; onSaved?: (id: string) => void }) {
  const input = useRef<HTMLTextAreaElement>(null);
  return <Composer taskId={taskId} detail={detail(taskId)} placeholder="Message the Agent" attention={false}
    textAreaRef={input} onSaved={onSaved} onEscape={() => {}} onShowMessage={() => {}} />;
}
beforeEach(() => { activateLocale("en"); });
afterEach(() => { cleanup(); });
const id = () => "attachment-ui-" + ++sequence;

it("adds a native-selected reference and sends an attachment-only message using the explicit send control", async () => {
  const taskId = id(), ref = reference(taskId), api = apiFor(ref), saved = vi.fn();
  render(<Fixture taskId={taskId} onSaved={saved} />, { wrapper: Provider });
  await waitFor(() => expect((screen.getByTestId("attachment-add") as HTMLButtonElement).disabled).toBe(false));
  const add = screen.getByRole("button", { name: "Add file" });
  expect(add.querySelector("svg")).not.toBeNull();
  expect(add.textContent).toBe("");
  fireEvent.click(add);
  await screen.findByText(ref.name);
  expect((screen.getByTestId("message-input") as HTMLTextAreaElement).value).toBe("");
  expect((screen.getByTestId("message-send") as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByTestId("message-send"));
  await waitFor(() => expect(saved).toHaveBeenCalledExactlyOnceWith(taskId));
  expect(api.chooseTaskAttachments).toHaveBeenCalledExactlyOnceWith(taskId);
  expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledOnce();
  expect(api.sendTaskUserMessageWithAttachments.mock.calls[0]?.[0]).toMatchObject({ taskId, content: "", attachmentIds: [ref.id] });
  expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
  expect(screen.queryByTestId("attachment-drafts")).toBeNull();
});

it("blocks old hosts and only permits text after the operator explicitly removes the reference", async () => {
  const taskId = id(), ref = reference(taskId), current = apiFor(ref);
  await taskMessages.prepareAttachments(taskId, "choose", current);
  const oldHost = { sendTaskUserMessage: vi.fn(async (key: string, text: string) => detail(key, [message(key, 1, text)])) };
  Object.defineProperty(window, "sovereign", { configurable: true, value: oldHost });
  render(<Fixture taskId={taskId} />, { wrapper: Provider });
  await screen.findByText(/Attachments are unavailable in this local service/);
  fireEvent.change(screen.getByTestId("message-input"), { target: { value: "keep the attachment" } });
  expect((screen.getByTestId("message-send") as HTMLButtonElement).disabled).toBe(true);
  expect(oldHost.sendTaskUserMessage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Remove layout-review.png" }));
  expect((screen.getByTestId("message-send") as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByTestId("message-send"));
  await waitFor(() => expect(oldHost.sendTaskUserMessage).toHaveBeenCalledExactlyOnceWith(taskId, "keep the attachment"));
});

it("routes image-pixel paste through native saving but leaves an ordinary text paste alone", async () => {
  const taskId = id(), ref = reference(taskId, "clipboard-image"), api = apiFor(ref);
  render(<Fixture taskId={taskId} />, { wrapper: Provider });
  const input = screen.getByTestId("message-input");
  fireEvent.paste(input, { clipboardData: { files: [], items: [], types: ["text/plain"], getData: () => "ordinary text" } });
  expect(api.pasteTaskAttachments).not.toHaveBeenCalled();
  fireEvent.paste(input, { clipboardData: { files: [{ type: "image/png" }], items: [{ kind: "file" }], types: ["Files"], getData: () => "" } });
  await screen.findByText("Path reference · saved clipboard image");
  expect(api.pasteTaskAttachments).toHaveBeenCalledExactlyOnceWith(taskId);
});


it("pastes from the labelled icon in one click and locks both controls while native preparation is pending", async () => {
  const taskId = id(), ref = reference(taskId, "clipboard-image"), api = apiFor(ref);
  const prepared = deferred<{ kind: "clipboard-image"; attachments: DesktopTaskAttachmentReference[] }>();
  api.pasteTaskAttachments.mockImplementationOnce(() => prepared.promise);
  render(<Fixture taskId={taskId} />, { wrapper: Provider });
  const paste = screen.getByRole("button", { name: "Paste file" }) as HTMLButtonElement;
  const add = screen.getByRole("button", { name: "Add file" }) as HTMLButtonElement;
  await waitFor(() => expect(paste.disabled).toBe(false));
  expect(paste.querySelector("svg")).not.toBeNull();
  expect(paste.textContent).toBe("");
  fireEvent.click(paste);
  await waitFor(() => { expect(paste.disabled).toBe(true); expect(add.disabled).toBe(true); });
  await act(async () => { prepared.resolve({ kind: "clipboard-image", attachments: [ref] }); });
  await screen.findByText(ref.name);
  expect(api.pasteTaskAttachments).toHaveBeenCalledExactlyOnceWith(taskId);
  expect(api.chooseTaskAttachments).not.toHaveBeenCalled();
});

it("keeps a pending file selection bound to the captured task when the conversation changes", async () => {
  const a = id(), b = id(), ref = reference(a), api = apiFor(ref);
  const picked = deferred<{ kind: "files"; attachments: DesktopTaskAttachmentReference[] }>();
  api.chooseTaskAttachments.mockImplementationOnce(() => picked.promise);
  const view = render(<Fixture taskId={a} />, { wrapper: Provider });
  await waitFor(() => expect((screen.getByTestId("attachment-add") as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByTestId("attachment-add"));
  await screen.findByText("Preparing references…");
  view.rerender(<Fixture taskId={b} />);
  await act(async () => { picked.resolve({ kind: "files", attachments: [ref] }); });
  expect(taskMessages.get(a).draft.attachments).toEqual([ref]);
  expect(taskMessages.get(b).draft.attachments).toEqual([]);
  expect(screen.queryByText(ref.name)).toBeNull();
});

it("checks a saved reference by opaque id and keeps a missing file distinct from message acknowledgement", async () => {
  const taskId = id(), ref = { ...reference(taskId), name: "<script>literal.png", scope: "single-file" as const }, api = apiFor(ref);
  api.inspectTaskAttachments.mockResolvedValueOnce([{ reference: ref, state: "missing" }]);
  const saved = message(taskId, 1, "", { attachments: [ref], requestId: "saved-reference-request" });
  const view = render(<MessageItem message={saved} continued={false} announceReceipt hasAgent candidate={false} />, { wrapper: Provider });
  expect(screen.getByText(ref.name)).toBeDefined();
  expect(view.container.querySelector("img,script,a[href]")).toBeNull();
  fireEvent.click(screen.getByTestId("attachment-inspect"));
  await screen.findByText("The original location is unavailable. The file may have moved or been deleted.");
  expect(api.inspectTaskAttachments).toHaveBeenCalledExactlyOnceWith(taskId, [ref.id]);
  expect(screen.getByTestId("message-receipt").dataset.receipt).toBe("saved");
  expect(screen.getByText("Only this file · this task")).toBeDefined();
});

it("updates attachment labels in-place when the operator switches to Chinese", async () => {
  const taskId = id(), ref = reference(taskId), api = apiFor(ref);
  await taskMessages.prepareAttachments(taskId, "choose", api);
  render(<Fixture taskId={taskId} />, { wrapper: Provider });
  const remove = screen.getByRole("button", { name: "Remove layout-review.png" });
  await act(async () => { activateLocale("zh-CN"); });
  expect(screen.getByRole("button", { name: "移除 layout-review.png" })).toBe(remove);
  expect(screen.getByText("路径引用 · 原文件")).toBeDefined();
  expect(screen.getByRole("button", { name: "添加文件" })).toBeDefined();
  expect(screen.getByRole("button", { name: "粘贴文件" })).toBeDefined();
});
