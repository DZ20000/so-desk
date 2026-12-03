import { ipcMain, type IpcMainInvokeEvent } from "electron";
import {
  IPC_CHANNELS,
  type DesktopTaskAttachmentCapabilities,
  type DesktopTaskAttachmentBatch,
  type DesktopTaskAttachmentInspection,
  type DesktopTaskUserMessageWithAttachmentsInput,
  type DesktopTaskDetail,
  type DesktopTaskWorkspaceSnapshot,
  type DesktopTaskWorkspaceSearch,
  type DesktopTaskArchiveFilter,
  type DesktopTaskOrganizationCommand,
  type DesktopTaskOrganizationResult,
  type TaskCoordinationOperatorInbox,
} from "./shared.js";

interface TaskIpcController {
  readonly taskAttachmentCapabilities: () => Promise<DesktopTaskAttachmentCapabilities>;
  readonly chooseTaskAttachments: (taskId: string) => Promise<DesktopTaskAttachmentBatch>;
  readonly pasteTaskAttachments: (taskId: string) => Promise<DesktopTaskAttachmentBatch>;
  readonly previewTaskImage?: (taskId: string, attachmentId: string, offsetBytes?: number, sourceTaskId?: string) => Promise<import("@sovereign/control-plane-contract").TaskImagePreview>;
  readonly inspectTaskAttachments: (taskId: string, attachmentIds: readonly string[], sourceTaskId?: string) => Promise<readonly DesktopTaskAttachmentInspection[]>;
  readonly addTaskUserMessageWithAttachments: (input: DesktopTaskUserMessageWithAttachmentsInput) => Promise<DesktopTaskDetail>;
  readonly taskWorkspaceSnapshot: (
    offset?: number,
    limit?: number,
    archiveFilter?: DesktopTaskArchiveFilter,
    search?: DesktopTaskWorkspaceSearch,
  ) => Promise<DesktopTaskWorkspaceSnapshot>;
  readonly organizeTasks: (input: DesktopTaskOrganizationCommand) => Promise<DesktopTaskOrganizationResult>;
  readonly taskDetail: (
    taskId: string,
    messageLimit?: number,
    beforeSequence?: number | string,
  ) => Promise<DesktopTaskDetail>;
  readonly taskCoordinationInbox: (
    taskId: string,
    beforeSequence?: number,
    limit?: number,
  ) => Promise<TaskCoordinationOperatorInbox>;
  readonly addTaskUserMessage: (
    taskId: string,
    content: string,
  ) => Promise<DesktopTaskDetail>;
}
function taskId(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 128)
    throw new Error("Task id must contain 1 through 128 characters.");
  return value;
}
function optionalInteger(
  value: unknown,
  fallback: number | undefined,
  minimum: number,
  maximum: number,
  label: string,
): number | undefined {
  if (value === undefined) return fallback;
  if (
    !Number.isSafeInteger(value) ||
    Number(value) < minimum ||
    Number(value) > maximum
  )
    throw new Error(
      `${label} must be an integer from ${minimum} through ${maximum}.`,
    );
  return Number(value);
}
function attachmentIds(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length > 8 || new Set(value).size !== value.length ||
      value.some(id => typeof id !== "string" || !/^[0-9a-f-]{36}$/iu.test(id))) {
    throw new Error("Task attachment ids are invalid.");
  }
  return value as string[];
}

export function registerTaskIpc(
  controller: TaskIpcController,
  assertTrustedSender: (event: IpcMainInvokeEvent) => void,
  withAttachmentSender?: <T>(event: IpcMainInvokeEvent, taskId: string, action: () => Promise<T>) => Promise<T>,
  assertTaskScope?: (event: IpcMainInvokeEvent, taskId?: string | null) => void,
): void {
  ipcMain.handle(IPC_CHANNELS.getTaskAttachmentCapabilities, async event => {
    assertTrustedSender(event);
    assertTaskScope?.(event, null);
    return await controller.taskAttachmentCapabilities();
  });
  for (const [channel, method] of [
    [IPC_CHANNELS.chooseTaskAttachments, "chooseTaskAttachments"],
    [IPC_CHANNELS.pasteTaskAttachments, "pasteTaskAttachments"],
  ] as const) ipcMain.handle(channel, async (event, id: unknown) => {
    assertTrustedSender(event);
    const selected = taskId(id);
    assertTaskScope?.(event, selected);
    const action = () => controller[method](selected);
    return await (withAttachmentSender === undefined ? action() : withAttachmentSender(event, selected, action));
  });
  ipcMain.handle(IPC_CHANNELS.previewTaskImage, async (event, id: unknown, imageId: unknown, offset: unknown = 0, source: unknown = undefined) => {
    assertTrustedSender(event);
    const selected = taskId(id);
    assertTaskScope?.(event, selected);
    if (typeof imageId !== "string" || !/^[0-9a-f-]{36}$/iu.test(imageId) || !controller.previewTaskImage) throw new Error("Task image preview unavailable.");
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) throw new Error("Invalid image offset.");
    return source === undefined ? controller.previewTaskImage(selected, imageId, offset) : controller.previewTaskImage(selected, imageId, offset, taskId(source));
  });
  ipcMain.handle(IPC_CHANNELS.inspectTaskAttachments, async (event, id: unknown, ids: unknown, source: unknown = undefined) => {
    assertTrustedSender(event);
    assertTaskScope?.(event, taskId(id));
    return await (source === undefined ? controller.inspectTaskAttachments(taskId(id), attachmentIds(ids)) : controller.inspectTaskAttachments(taskId(id), attachmentIds(ids), taskId(source)));
  });
  ipcMain.handle(IPC_CHANNELS.sendTaskUserMessageWithAttachments, async (event, value: unknown) => {
    assertTrustedSender(event);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Task attachment message is invalid.");
    const input = value as Record<string, unknown>;
    assertTaskScope?.(event, taskId(input.taskId));
    const ids = attachmentIds(input.attachmentIds);
    if (typeof input.content !== "string" || input.content.length > 8_000 ||
        (input.content.trim().length === 0 && ids.length === 0) ||
        typeof input.requestId !== "string" || !/^[0-9a-f-]{36}$/iu.test(input.requestId)) {
      throw new Error("Task attachment message content or request identity is invalid.");
    }
    return await controller.addTaskUserMessageWithAttachments({
      taskId: taskId(input.taskId), content: input.content, attachmentIds: ids, requestId: input.requestId,
      ...(input.replyAnswer === undefined ? {} : { replyAnswer: input.replyAnswer as import("@sovereign/control-plane-contract").TaskReplyAnswer }),
    });
  });
  ipcMain.handle(
    IPC_CHANNELS.getTaskWorkspace,
    async (event, offset: unknown, limit: unknown, archiveFilter: unknown, search: unknown) => {
      assertTrustedSender(event);
      assertTaskScope?.(event);
      return await controller.taskWorkspaceSnapshot(
        optionalInteger(offset, 0, 0, Number.MAX_SAFE_INTEGER, "Task snapshot offset")!,
        optionalInteger(limit, 64, 1, 100, "Task snapshot limit")!,
        archiveFilter as DesktopTaskArchiveFilter | undefined,
        search as DesktopTaskWorkspaceSearch | undefined,
      );
    },
  );
  ipcMain.handle(IPC_CHANNELS.organizeTasks, async (event, input: unknown) => {
    assertTrustedSender(event);
    assertTaskScope?.(event);
    return await controller.organizeTasks(input as DesktopTaskOrganizationCommand);
  });
  ipcMain.handle(
    IPC_CHANNELS.getTaskDetail,
    async (event, id: unknown, limit: unknown, before: unknown) => {
      assertTrustedSender(event);
    assertTaskScope?.(event, taskId(id));
      return await controller.taskDetail(
        taskId(id),
        typeof limit === "number" && Number.isInteger(limit)
          ? Math.max(1, Math.min(limit, 500))
          : 200,
        typeof before === "string" && before.length > 0 && before.length <= 2048 ? before : optionalInteger(before, undefined, 1, Number.MAX_SAFE_INTEGER, "Conversation cursor"),
      );
    },
  );
  ipcMain.handle(
    IPC_CHANNELS.getTaskCoordinationInbox,
    async (event, id: unknown, before: unknown, limit: unknown) => {
      assertTrustedSender(event);
    assertTaskScope?.(event, taskId(id));
      return await controller.taskCoordinationInbox(
        taskId(id),
        optionalInteger(
          before,
          undefined,
          1,
          Number.MAX_SAFE_INTEGER,
          "Coordination inbox cursor",
        ),
        optionalInteger(limit, 50, 1, 100, "Coordination inbox limit")!,
      );
    },
  );
  ipcMain.handle(
    IPC_CHANNELS.sendTaskUserMessage,
    async (event, id: unknown, content: unknown) => {
      assertTrustedSender(event);
    assertTaskScope?.(event, taskId(id));
      if (
        typeof content !== "string" ||
        content.trim().length === 0 ||
        content.length > 8_000
      )
        throw new Error(
          "Task message must contain 1 through 8,000 characters.",
        );
      return await controller.addTaskUserMessage(taskId(id), content);
    },
  );
}
