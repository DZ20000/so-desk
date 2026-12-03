// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@lingui/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { DesktopTaskUserMessageWithAttachmentsInput, TaskReplyBlock } from "@sovereign/control-plane-contract";
vi.mock("../../../src/renderer/features/tasks/write-effects.js", () => ({ afterTaskWrite: vi.fn() }));
vi.hoisted(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, media: "", addEventListener() {}, removeEventListener() {} }) });
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class { observe() {} unobserve() {} disconnect() {} } });
});
import { activateLocale, i18n } from "../../../src/renderer/i18n/index.js";
import { TaskReply } from "../../../src/renderer/features/tasks/TaskReply.js";
import "../../../src/renderer/features/tasks/batch-send-messages.js";
import { replyImageFixture } from "../../../../../tests/integration/task-reply-image-fixture.js";
import { detail, message } from "../tasks-domain/fixtures.js";
function Provider({ children }: { children: ReactNode }) { return <I18nProvider i18n={i18n}>{children}</I18nProvider>; }
afterEach(cleanup);

it("renders independently ordered blocks, switches sections, opens the image and submits one answer that stays selected on replay", async () => {
  activateLocale("en");
  const source = message("task-a", 1, "Plain fallback", { role: "assistant", blocks: [
    { type: "markdown", text: "# A finished image" },
    { type: "tabs", tabs: [{ id: "preview", label: "Preview", blocks: [{ type: "image", attachmentId: "image-id", alt: "Local preview" }] },
      { id: "details", label: "Details", blocks: [{ type: "markdown", text: "**PNG** details" }] }] },
    { type: "choices", questionId: "style", prompt: "Which version?", options: [{ id: "mountain", label: "Mountain" }, { id: "coast", label: "Coast" }] },
  ] });
  const answer = { optionId: "mountain", label: "Mountain", messageId: "user-answer" };
  const replay = { ...source, blocks: source.blocks!.map(b => b.type === "choices" ? { ...b, answer } : b) as TaskReplyBlock[] };
  const png = replyImageFixture();
  const preview = vi.fn(async (_task: string, _id: string, offsetBytes = 0) => {
    const data = png.subarray(offsetBytes, offsetBytes + 192 * 1024), next = offsetBytes + data.length;
    return { mimeType: "image/png", imageBase64: data.toString("base64"), offsetBytes, sizeBytes: png.length, nextOffsetBytes: next < png.length ? next : null };
  });
  const send = vi.fn(async (_input: DesktopTaskUserMessageWithAttachmentsInput) => ({ ...detail("task-a", [replay, message("task-a", 2, "Mountain", { id: answer.messageId })]),
    replyAnswerReceipt: { ...answer, sourceMessageId: source.id, questionId: "style" } }));
  Object.defineProperty(window, "sovereign", { configurable: true, value: { previewTaskImage: preview, sendTaskUserMessageWithAttachments: send } });
  const view = render(<TaskReply message={source} />, { wrapper: Provider });
  expect(screen.getByRole("heading", { name: "A finished image" })).toBeDefined();
  const image = await screen.findByAltText("Local preview");
  expect(image.getAttribute("src")).toBe("data:image/png;base64," + png.toString("base64"));
  expect(preview).toHaveBeenCalledWith("task-a", "image-id", 0);
  expect(preview.mock.calls.length).toBeGreaterThan(1);
  fireEvent.click(screen.getByRole("button", { name: "View Local preview" }));
  expect(await screen.findByRole("dialog", { name: "Local preview" })).toBeDefined();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape", code: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("radio", { name: "Details" }));
  expect(await screen.findByText("PNG")).toBeDefined();
  expect(screen.queryByAltText("Local preview")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Mountain" }));
  expect(await screen.findByText("Answered · Mountain")).toBeDefined();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![0]).toMatchObject({ taskId: "task-a", content: "Mountain", attachmentIds: [], replyAnswer: { messageId: source.id, questionId: "style", optionId: "mountain" } });
  view.unmount();
  render(<TaskReply message={replay} />, { wrapper: Provider });
  expect(screen.getByText("Answered · Mountain")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Mountain" })).toBeNull();
  expect(send).toHaveBeenCalledTimes(1);
});

it("retains a readable fallback and makes a failed scoped image retryable", async () => {
  activateLocale("en");
  const preview = vi.fn().mockRejectedValueOnce(new Error("missing")).mockResolvedValue({ mimeType: "image/png", imageBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=" });
  Object.defineProperty(window, "sovereign", { configurable: true, value: { previewTaskImage: preview } });
  const source = message("task-a", 1, "**Old history**", { role: "assistant" });
  const view = render(<TaskReply message={source} />, { wrapper: Provider });
  expect(screen.getByText("Old history")).toBeDefined();
  view.rerender(<TaskReply message={{ ...source, blocks: [{ type: "image", attachmentId: "image-id", alt: "Recoverable" }] }} />);
  expect(await screen.findByText(/Image unavailable/)).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByAltText("Recoverable")).toBeDefined();
  expect(preview).toHaveBeenCalledTimes(2);
});

it("uses the bound main Task for a merged origin image and saves a choice even outside the short history window", async () => {
  activateLocale("en");
  const source = message("origin", 1, "Original", { role: "assistant", blocks: [
    { type: "image", attachmentId: "original-image", alt: "Merged original" },
    { type: "choices", questionId: "keep", prompt: "Preserve?", options: [{ id: "yes", label: "Keep it" }] },
  ] });
  const preview = vi.fn(async () => ({ mimeType: "image/png",
    imageBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=" }));
  const saved = message("main", 2, "Keep it");
  const send = vi.fn(async (_input: DesktopTaskUserMessageWithAttachmentsInput) => ({
    ...detail("main"), userMessageReceipt: saved,
    replyAnswerReceipt: { sourceMessageId: source.id, questionId: "keep", optionId: "yes", label: "Keep it", messageId: saved.id },
  }));
  Object.defineProperty(window, "sovereign", { configurable: true, value: { previewTaskImage: preview, sendTaskUserMessageWithAttachments: send } });
  render(<TaskReply message={source} conversationTaskId="main" />, { wrapper: Provider });
  await screen.findByAltText("Merged original");
  expect(preview).toHaveBeenCalledWith("main", "original-image", 0, "origin");
  fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
  expect(await screen.findByText("Answered · Keep it")).toBeDefined();
  expect(send.mock.calls[0]![0]).toMatchObject({ taskId: "main", replyAnswer: { messageId: source.id, questionId: "keep", optionId: "yes" } });
});
