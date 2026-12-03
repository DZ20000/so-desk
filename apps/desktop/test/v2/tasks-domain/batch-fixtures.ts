import { vi } from "vitest";
import type {
  DesktopTaskAttachmentInspection, DesktopTaskDetail, DesktopTaskUserMessageWithAttachmentsInput,
} from "../../../src/shared.js";
import { detail, message } from "./fixtures.js";

export function batchReceipt(input: DesktopTaskUserMessageWithAttachmentsInput, sequence = 1): DesktopTaskDetail {
  return detail(input.taskId, [message(input.taskId, sequence, input.content, {
    requestId: input.requestId, attachments: [],
  })]);
}

/** Versioned text sends use the same request-id capability as path-reference messages. */
export function versionedTaskMessageApi(
  save: (input: DesktopTaskUserMessageWithAttachmentsInput) => Promise<DesktopTaskDetail> = async input => batchReceipt(input),
) {
  return {
    getTaskAttachmentCapabilities: vi.fn(async () => ({
      schemaVersion: "scr.task-attachments/v1" as const, maxAttachments: 8, maxClipboardImageBytes: 6 * 1024 * 1024,
    })),
    inspectTaskAttachments: vi.fn(async (): Promise<readonly DesktopTaskAttachmentInspection[]> => []),
    sendTaskUserMessage: vi.fn(async (taskId: string, content: string) => detail(taskId, [message(taskId, 1, content)])),
    sendTaskUserMessageWithAttachments: vi.fn(save),
  };
}
