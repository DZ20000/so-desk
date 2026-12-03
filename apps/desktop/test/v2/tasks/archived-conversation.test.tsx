// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { DesktopTaskDetail, DesktopTaskOrganizationCommand, DesktopTaskOrganizationResult } from "../../../src/shared.js";
import { Conversation } from "../../../src/renderer/features/tasks/Conversation.js";
import { taskMessages } from "../../../src/renderer/features/tasks/domain/index.js";
import { initializeWindowContext } from "../../../src/renderer/platform/window-context.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { activateLocale } from "../../../src/renderer/i18n/index.js";
import { renderFeature } from "../settings/component-harness.js";
import { detail, message, setupTaskApi } from "../tasks-data/harness.js";

const at = "2026-01-02T12:00:00.000Z";
beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= function scrollIntoView() {};
});
afterEach(async () => {
  cleanup(); queryClient.clear();
  Reflect.deleteProperty(window, "sovereignTaskWindows");
  await initializeWindowContext();
});

function setup(taskId: string) {
  const f = setupTaskApi(); activateLocale("en");
  const record = message(taskId, 1, "  中文 <literal> & original record  ", { acknowledgedAt: at });
  const original = detail(taskId, [record], "succeeded");
  let current: DesktopTaskDetail = { ...original, task: { ...original.task, archivedAt: at, mergedIntoTaskId: null } };
  f.api.getTaskDetail.mockImplementation(async () => current);
  const organizeTasks = vi.fn(async (input: DesktopTaskOrganizationCommand): Promise<DesktopTaskOrganizationResult> => {
    current = { ...current, task: { ...current.task, archivedAt: null, mergedIntoTaskId: null } };
    return { schemaVersion: "scr.task-organization/v1", mode: input.mode, operation: input.operation, projectId: input.projectId,
      observedAt: at, examinedTaskCount: 1, eligibleTaskIds: [taskId], appliedTaskIds: [taskId], items: [] };
  });
  Object.defineProperty(window, "sovereign", { configurable: true, value: { ...f.api, organizeTasks } });
  return { ...f, organizeTasks, record, original };
}

it("reads archived records with no composer and restores explicitly without sending the retained draft", async () => {
  const taskId = "archived-conversation";
  const f = setup(taskId);
  taskMessages.edit(taskId, "Retain this local draft");
  renderFeature(<Conversation taskId={taskId} active mode="full" />);
  await screen.findByTestId("task-archived-notice");
  const row = screen.getByTestId("task-message");
  expect(row.dataset.messageId).toBe(f.record.id);
  expect(row.querySelector('[data-testid="message-body"]')?.textContent).toBe(f.record.content);
  expect(screen.queryByTestId("message-input")).toBeNull();
  expect(screen.queryByTestId("message-send")).toBeNull();
  expect(f.organizeTasks).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("task-archived-restore"));
  await waitFor(() => expect(screen.queryByTestId("task-archived-notice")).toBeNull());
  expect((screen.getByTestId("message-input") as HTMLTextAreaElement).value).toBe("Retain this local draft");
  expect(screen.getByTestId("task-message")).toBe(row);
  expect(f.organizeTasks).toHaveBeenCalledExactlyOnceWith({ mode: "apply", operation: "restore", projectId: f.original.task.projectId,
    tasks: [{ taskId, expectedUpdatedAt: f.original.task.updatedAt }] });
  expect(f.api.sendTaskUserMessage).not.toHaveBeenCalled();
  expect(f.api.acknowledgeTaskMessage).not.toHaveBeenCalled();
  expect(f.api.claimTask).not.toHaveBeenCalled();
});

it("keeps an archived independent task window read-only and directs restoration to the workbench", async () => {
  const taskId = "archived-child";
  const f = setup(taskId);
  Object.defineProperty(window, "sovereignTaskWindows", { configurable: true, value: {
    readContext: vi.fn(async () => ({ kind: "task", taskId })), open: vi.fn(), showInWorkbench: vi.fn(),
    onWorkbenchTaskRequested: vi.fn(() => () => {}),
  } });
  await initializeWindowContext();
  renderFeature(<Conversation taskId={taskId} active mode="simple" />);
  await screen.findByTestId("task-archived-workbench");
  expect(screen.queryByTestId("task-archived-restore")).toBeNull();
  expect(screen.queryByTestId("message-input")).toBeNull();
  expect(screen.getByTestId("task-message").dataset.messageId).toBe(f.record.id);
  expect(f.organizeTasks).not.toHaveBeenCalled();
  expect(f.api.getTaskWorkspace).not.toHaveBeenCalled();
  expect(f.api.getTaskDetail.mock.calls.every(([id]) => id === taskId)).toBe(true);
  expect(f.api.sendTaskUserMessage).not.toHaveBeenCalled();
});
