import { assertTaskUnarchived } from "./task-organization.js";
import type { DesktopTaskAttachmentReference, DesktopTaskDetail, DesktopTaskMessage, DesktopTaskSummary,
  DesktopTaskUserMessageWithAttachmentsInput } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";
import type { TaskAttachmentStore } from "./task-attachment-store.js";
import type { TaskContinuationStore } from "./task-continuation-store.js";
import { boundedText, isoNow, MAX_MESSAGES, requiredText, TASK_MUTATION_MESSAGE_WINDOW } from "./task-registry-model.js";

interface TaskUserMessagePorts {
  readonly message: (taskId: string, messageId: string) => DesktopTaskMessage | null;
  readonly task: (id: string) => DesktopTaskSummary;
  readonly transaction: <T>(action: () => T) => T;
  readonly append: (taskId: string, content: string, now: string,
    attachments?: readonly DesktopTaskAttachmentReference[], requestId?: string) => DesktopTaskMessage;
  readonly touchProject: (projectId: string, now: string) => void;
  readonly changed: () => void;
  readonly detail: (taskId: string, limit: number) => DesktopTaskDetail;
  readonly attachments: TaskAttachmentStore;
  readonly continuation: TaskContinuationStore;
  readonly replies: import("./task-reply.js").TaskReplyStore;
}
/** The two trusted local save paths share one post-commit continuation trigger. */
export class TaskUserMessages {
  constructor(readonly ports: TaskUserMessagePorts) {}
  add(taskId: string, content: string): DesktopTaskDetail {
    const text = requiredText(content, "Message", 8_000), now = isoNow();
    this.ports.transaction(() => {
      const task = this.ports.task(taskId);
      assertTaskUnarchived(task);
      const message = this.ports.append(taskId, text, now);
      this.ports.continuation.enqueueHuman(task, message);
      this.ports.touchProject(task.projectId, now);
    });
    this.#committed(); return this.ports.detail(taskId, TASK_MUTATION_MESSAGE_WINDOW);
  }
  async withAttachments(input: DesktopTaskUserMessageWithAttachmentsInput): Promise<DesktopTaskDetail> {
    this.ports.task(input.taskId);
    if (typeof input.content !== "string" || typeof input.requestId !== "string"
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(input.requestId)) {
      throw new RuntimeError("INVALID_INPUT", "The task send request is invalid.", 400);
    }
    input = this.ports.replies.answer(input);
    const content = boundedText(input.content, "Message", 8_000);
    if (content.length === 0 && input.attachmentIds.length === 0) throw new RuntimeError("INVALID_INPUT", "A message needs text or a file reference.", 400);
    const existing = () => this.ports.attachments.existingRequest(input.taskId, input.requestId, content, input.attachmentIds);
    const previous = this.ports.replies.receipt(input)?.messageId ?? existing();
    const attachments = previous === null ? await this.ports.attachments.forMessage(input.taskId, input.attachmentIds) : [];
    let messageId = previous, added = false;
    if (previous === null) this.ports.transaction(() => {
      this.ports.replies.answer(input); // Recheck the exact origin relation after asynchronous attachment inspection.
      messageId = this.ports.replies.receipt(input)?.messageId ?? existing();
      if (messageId !== null) return;
      const task = this.ports.task(input.taskId), now = isoNow();
      assertTaskUnarchived(task);
      const message = this.ports.append(input.taskId, content, now, attachments, input.requestId);
      this.ports.replies.saveAnswer(input, message.id);
      this.ports.attachments.publish(message.id, input.taskId, input.attachmentIds);
      this.ports.attachments.recordRequest(input.taskId, input.requestId, content, input.attachmentIds, message.id);
      this.ports.continuation.enqueueHuman(task, message);
      this.ports.touchProject(task.projectId, now);
      messageId = message.id; added = true;
    });
    if (added) this.#committed();
    const detail = this.ports.detail(input.taskId, added ? TASK_MUTATION_MESSAGE_WINDOW : MAX_MESSAGES);
    const userMessageReceipt = this.ports.message(input.taskId, messageId!);
    if (!input.replyAnswer && userMessageReceipt === null) {
      throw new RuntimeError("TASK_MESSAGE_RECEIPT_EXPIRED", "This request was already saved, but its receipt is no longer in retained history. It was not sent again.", 409);
    }
    const replyAnswerReceipt = this.ports.replies.receipt(input);
    return { ...detail, ...(userMessageReceipt === null ? {} : { userMessageReceipt }), ...(replyAnswerReceipt ? { replyAnswerReceipt } : {}) };
  }
  #committed(): void { this.ports.changed(); this.ports.continuation.humanCommitted(); }
}
