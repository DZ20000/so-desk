// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BatchTaskSend } from "../../../src/renderer/features/tasks/BatchTaskSend.js";
import { BatchTaskSendDialog } from "../../../src/renderer/features/tasks/BatchTaskSendDialog.js";
import { setTaskBatchDialogOpen } from "../../../src/renderer/features/tasks/batch-send-ui.js";
import { taskMessageBatches, taskMessages } from "../../../src/renderer/features/tasks/domain/index.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { activateLocale } from "../../../src/renderer/i18n/index.js";
import { renderFeature } from "../settings/component-harness.js";
import { detail, setupTaskApi, task } from "../tasks-data/harness.js";
import { batchReceipt, versionedTaskMessageApi } from "../tasks-domain/batch-fixtures.js";

beforeEach(() => {
  activateLocale("en");
  const batch = taskMessageBatches.get().batch;
  if (batch !== null) taskMessageBatches.clear(batch.id);
  taskMessageBatches.editDraft({ text: "", taskIds: [] });
  setTaskBatchDialogOpen(false);
});
afterEach(() => { cleanup(); queryClient.clear(); setTaskBatchDialogOpen(false); });

function entries(ids: readonly string[]) {
  return ids.map(id => ({ task: task(id, { title: "Task " + id }), projectId: "test-project", projectName: "Test", projectRoot: "C:/Projects/test" }));
}

describe("explicit batch message interaction", () => {
  it("requires an explicit selection, retains the batch through close, and retries only a reviewed uncertain task", async () => {
    const f = setupTaskApi();
    let bAttempts = 0;
    const versioned = versionedTaskMessageApi(async input => {
      if (input.taskId === "batch-ui-b" && ++bAttempts === 1) throw new Error("connection closed before acknowledgement");
      return batchReceipt(input);
    });
    const api = { ...f.api, ...versioned };
    Object.defineProperty(window, "sovereign", { configurable: true, value: api });
    api.getTaskDetail.mockImplementation(async id => detail(id));
    const choices = entries(["batch-ui-a", "batch-ui-b", "batch-ui-c"]);
    taskMessages.edit("batch-ui-a", "Keep my individual draft");
    const view = renderFeature(<><BatchTaskSend entries={choices} /><BatchTaskSendDialog entries={choices} /></>);
    fireEvent.click(screen.getByTestId("task-batch-open"));
    expect(screen.getByTestId("task-batch-send").hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Task batch-ui-a" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Task batch-ui-b" }));
    fireEvent.change(screen.getByTestId("task-batch-input"), { target: { value: "How is progress?" } });
    fireEvent.click(screen.getByTestId("task-batch-send"));
    await waitFor(() => expect(taskMessageBatches.get().batch?.items.map(item => item.phase)).toEqual(["saved", "uncertain"]));
    const batchId = taskMessageBatches.get().batch!.id;
    const identities = taskMessageBatches.get().batch!.items.map(item => item.requestId);
    expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledTimes(2);
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
    expect(api.sendTaskUserMessageWithAttachments.mock.calls.map(([input]) => input.taskId).sort()).toEqual(["batch-ui-a", "batch-ui-b"]);
    expect(api.sendTaskUserMessageWithAttachments.mock.calls.every(([input]) => input.attachmentIds.length === 0)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    view.unmount();
    renderFeature(<><BatchTaskSend entries={choices} /><BatchTaskSendDialog entries={choices} /></>);
    fireEvent.click(screen.getByTestId("task-batch-open"));
    expect(taskMessageBatches.get().batch?.id).toBe(batchId);
    expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledTimes(2);
    let row = document.querySelector<HTMLElement>('[data-task-id="batch-ui-b"][data-result]')!;
    expect(within(row).queryByRole("button", { name: "Retry after checking" })).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "Check result" }));
    await waitFor(() => expect(taskMessageBatches.get().batch?.items[1]?.reviewToken).not.toBeNull());
    expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledTimes(2);
    row = document.querySelector<HTMLElement>('[data-task-id="batch-ui-b"][data-result]')!;
    fireEvent.click(within(row).getByRole("button", { name: "Retry after checking" }));
    await waitFor(() => expect(taskMessageBatches.get().batch?.items.map(item => item.phase)).toEqual(["saved", "saved"]));
    expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledTimes(3);
    expect(api.sendTaskUserMessageWithAttachments.mock.calls[2]![0].requestId).toBe(identities[1]);
    expect(api.sendTaskUserMessageWithAttachments.mock.calls.filter(([input]) => input.taskId === "batch-ui-a")).toHaveLength(1);
    expect(taskMessages.get("batch-ui-a").draft.text).toBe("Keep my individual draft");
    expect(taskMessageBatches.clear(batchId)).toBe(true);
  });

  it("caps recipients at five and preserves an unsent selection and text when dismissed", async () => {
    setupTaskApi();
    const choices = entries(["limit-a", "limit-b", "limit-c", "limit-d", "limit-e", "limit-f"]);
    renderFeature(<><BatchTaskSend entries={choices} /><BatchTaskSendDialog entries={choices} /></>);
    fireEvent.click(screen.getByTestId("task-batch-open"));
    for (const id of ["limit-a", "limit-b", "limit-c", "limit-d", "limit-e"]) fireEvent.click(screen.getByRole("checkbox", { name: "Task " + id }));
    expect((screen.getByRole("checkbox", { name: "Task limit-f" }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("task-batch-input"), { target: { value: "Keep this unsent text" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByTestId("task-batch-open"));
    expect((screen.getByTestId("task-batch-input") as HTMLTextAreaElement).value).toBe("Keep this unsent text");
    expect(taskMessageBatches.get().draft.taskIds).toHaveLength(5);
    expect(taskMessageBatches.get().batch).toBeNull();
    await act(async () => {});
  });

  it("returns focus after async send and explicit review so Escape still closes the results", async () => {
    const f = setupTaskApi();
    let releaseSend = () => {};
    let releaseReview = () => {};
    const sendGate = new Promise<void>(resolve => { releaseSend = resolve; });
    const reviewGate = new Promise<void>(resolve => { releaseReview = resolve; });
    const committed = new Map<string, ReturnType<typeof batchReceipt>>();
    const versioned = versionedTaskMessageApi(async input => {
      await sendGate;
      committed.set(input.taskId, batchReceipt(input));
      throw new Error("saved reply was lost");
    });
    const api = { ...f.api, ...versioned };
    Object.defineProperty(window, "sovereign", { configurable: true, value: api });
    api.getTaskDetail.mockImplementation(async id => {
      const saved = committed.get(id);
      if (saved === undefined) return detail(id);
      await reviewGate;
      return saved;
    });
    const choices = entries(["batch-focus"]);
    renderFeature(<><BatchTaskSend entries={choices} /><BatchTaskSendDialog entries={choices} /></>);
    fireEvent.click(screen.getByTestId("task-batch-open"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Task batch-focus" }));
    fireEvent.change(screen.getByTestId("task-batch-input"), { target: { value: "Keep focus in these results" } });
    const send = screen.getByTestId("task-batch-send");
    act(() => send.focus());
    fireEvent.click(send);
    await waitFor(() => expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledTimes(1));
    // Windows WebView2 blurs a focused action when it becomes disabled; jsdom does not.
    act(() => send.blur());
    await act(async () => { releaseSend(); await sendGate; });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Done" })));
    const review = screen.getByRole("button", { name: "Check result" });
    act(() => review.focus());
    fireEvent.click(review);
    await waitFor(() => expect((review as HTMLButtonElement).disabled).toBe(true));
    act(() => review.blur());
    await act(async () => { releaseReview(); await reviewGate; });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Check result" })).toBeNull());
    expect(taskMessageBatches.get().batch?.items[0]?.phase).toBe("saved");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Done" })));
    expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document.activeElement!, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(taskMessageBatches.clear(taskMessageBatches.get().batch!.id)).toBe(true);
  });

  it("keeps focus outside a closed dialog when a pending send finishes", async () => {
    const f = setupTaskApi();
    let releaseSend = () => {};
    const sendGate = new Promise<void>(resolve => { releaseSend = resolve; });
    const versioned = versionedTaskMessageApi(async input => { await sendGate; return batchReceipt(input); });
    const api = { ...f.api, ...versioned };
    Object.defineProperty(window, "sovereign", { configurable: true, value: api });
    api.getTaskDetail.mockImplementation(async id => detail(id));
    const choices = entries(["batch-closed-focus"]);
    renderFeature(<><button>Continue elsewhere</button><BatchTaskSend entries={choices} /><BatchTaskSendDialog entries={choices} /></>);
    fireEvent.click(screen.getByTestId("task-batch-open"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Task batch-closed-focus" }));
    fireEvent.change(screen.getByTestId("task-batch-input"), { target: { value: "Finish in the background" } });
    const send = screen.getByTestId("task-batch-send");
    act(() => send.focus());
    fireEvent.click(send);
    await waitFor(() => expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const outside = screen.getByRole("button", { name: "Continue elsewhere" });
    act(() => outside.focus());
    await act(async () => { releaseSend(); await sendGate; });
    await waitFor(() => expect(taskMessageBatches.get().batch?.items[0]?.phase).toBe("saved"));
    expect(document.activeElement).toBe(outside);
    expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledTimes(1);
    expect(taskMessageBatches.clear(taskMessageBatches.get().batch!.id)).toBe(true);
  });

});
