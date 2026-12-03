import { compareTaskHistoryMessages, type DesktopTaskDetail, type DesktopTaskMessage } from "@sovereign/control-plane-contract";
import { taskAttachmentReferences } from "./features/tasks/domain/attachments.js";
import { validateTaskStepList } from "./task-step-integrity.js";
import { validateTaskLatestReport } from "./task-latest-report-integrity.js";

export class TaskDetailIntegrityError extends Error {
  constructor(detail: string) { super(`Task detail integrity check failed: ${detail}`); this.name = "TaskDetailIntegrityError"; }
}
export function isTaskDetailIntegrityError(error: unknown): error is TaskDetailIntegrityError { return error instanceof TaskDetailIntegrityError; }
function integrityError(detail: string): TaskDetailIntegrityError { return new TaskDetailIntegrityError(detail); }
function count(value: number): boolean { return Number.isSafeInteger(value) && value >= 0; }

export function assertTaskDetailIntegrity(requestedTaskId: string, detail: DesktopTaskDetail): void {
  if (detail.task.id !== requestedTaskId) throw integrityError("returned task id does not match the requested task.");
  try { validateTaskStepList(detail.task.steps); validateTaskLatestReport(detail.task.latestReport); }
  catch (error) { throw integrityError(error instanceof Error ? error.message : String(error)); }
  if (!count(detail.task.messageCount) || !count(detail.task.coordinationPendingCount) ||
    !count(detail.task.unreadUserMessageCount) || detail.task.unreadUserMessageCount > detail.task.messageCount) {
    throw integrityError("task message counters are invalid.");
  }
  const history = detail.history, merged = history?.coverage === "merged";
  const sources = history?.sourceTaskIds ?? [requestedTaskId];
  if (history && (!["task-only", "merged"].includes(history.coverage) || !/^[0-9a-f]{64}$/u.test(history.version) ||
    sources.length === 0 || new Set(sources).size !== sources.length || !sources.includes(requestedTaskId) ||
    sources.some(id => typeof id !== "string" || id.length === 0 || !history.availableSourceTaskIds.includes(id)) ||
    !count(history.messageCount) || !count(history.unreadUserMessageCount) || history.unreadUserMessageCount > history.messageCount ||
    history.messageCount < detail.task.messageCount || history.unreadUserMessageCount < detail.task.unreadUserMessageCount ||
    !merged && (sources.length !== 1 || history.messageCount !== detail.task.messageCount || history.unreadUserMessageCount !== detail.task.unreadUserMessageCount))) {
    throw integrityError("history coverage is invalid.");
  }
  const total = history?.messageCount ?? detail.task.messageCount;
  const pending = history?.unreadUserMessageCount ?? detail.task.unreadUserMessageCount;
  if (detail.messages.length > total) throw integrityError("returned messages exceed the declared message count.");
  if (detail.messagesTruncated !== total > detail.messages.length) throw integrityError("message truncation state does not match the window size.");
  if (detail.oldestMessageSequence !== (merged ? null : detail.messages[0]?.sequence ?? null) ||
    detail.newestMessageSequence !== (merged ? null : detail.messages.at(-1)?.sequence ?? null)) {
    throw integrityError("message window boundaries are inconsistent.");
  }
  const ids = new Set<string>(), sequences = new Set<string>();
  let previous: DesktopTaskMessage | undefined, visiblePending = 0;
  for (const message of detail.messages) {
    if (!sources.includes(message.taskId)) throw integrityError("a message belongs to another task.");
    if (!message.id || ids.has(message.id)) throw integrityError("message ids are empty or duplicated.");
    ids.add(message.id);
    try { taskAttachmentReferences(message.taskId, message.attachments); }
    catch { throw integrityError("message attachment identities are invalid."); }
    if (message.requestId !== undefined && (typeof message.requestId !== "string" || !message.requestId || message.requestId.length > 200)) {
      throw integrityError("message request identity is invalid.");
    }
    const identity = message.taskId + ":" + message.sequence;
    if (!Number.isSafeInteger(message.sequence) || message.sequence < 1 || sequences.has(identity) ||
      previous && (merged ? compareTaskHistoryMessages(previous, message) >= 0 : previous.sequence >= message.sequence)) {
      throw integrityError("message sequences are not strictly increasing in their declared history order.");
    }
    if (merged && (!message.historyCursor || message.historyCursor.length > 2048)) throw integrityError("a merged message has no stable history cursor.");
    sequences.add(identity); previous = message;
    if (message.role === "user" && message.acknowledgedAt === null) visiblePending += 1;
  }
  const receipt = detail.userMessageReceipt;
  if (receipt) {
    if (!sources.includes(receipt.taskId) || receipt.role !== "user" || !receipt.id || !Number.isSafeInteger(receipt.sequence) ||
      receipt.sequence < 1 || !Number.isFinite(Date.parse(receipt.createdAt)) ||
      receipt.taskId !== requestedTaskId && detail.replyAnswerReceipt?.messageId !== receipt.id) throw integrityError("saved message receipt has an invalid origin.");
    try { taskAttachmentReferences(receipt.taskId, receipt.attachments); }
    catch { throw integrityError("saved message receipt has invalid attachments."); }
  }
  if (visiblePending > pending) throw integrityError("visible pending messages exceed the unread count.");
  if (detail.contextSummaries?.some(summary => !sources.includes(summary.taskId))) throw integrityError("a stage summary belongs to another history source.");
}
