import type { DesktopTaskDetail, DesktopTaskMessage, DesktopTaskMessageListInput, DesktopTaskMessagePage, DesktopTaskRelatedConversation, DesktopTaskSummary } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";
import type { TaskContextSummaries } from "./task-context-summaries.js";
import type { TaskMergedHistory } from "./task-merged-history.js";
import { taskMessagePage } from "./task-message-pages.js";
import { boundedMessagePage, MAX_MESSAGES, MAX_TASK_DETAIL_BYTES, MAX_TASK_MESSAGE_PAGE_BYTES, messageFromRow, messageSequenceValue, type MessageRow } from "./task-registry-model.js";
import type { TaskStatementCache } from "./task-statement-cache.js";

/** The legacy sequence reader stays local to one Task; only this versioned page advertises merged coverage. */
export function readTaskMessages(statements: TaskStatementCache, history: TaskMergedHistory, input: DesktopTaskMessageListInput): DesktopTaskMessagePage {
  const limit = Math.max(1, Math.min(input.limit ?? 100, MAX_MESSAGES));
  if (input.authorAgentId !== undefined && (typeof input.authorAgentId !== "string" || input.authorAgentId.length > 128 ||
      !input.authorAgentId.trim() || /[\u0000-\u001f\u007f]/u.test(input.authorAgentId))) {
    throw new RuntimeError("INVALID_INPUT", "Author Agent ID must be an exact nonempty identity of at most 128 characters.", 400);
  }
  if (input.latest !== undefined && typeof input.latest !== "boolean") throw new RuntimeError("INVALID_INPUT", "Latest must be a boolean.", 400);
  const selection = input.authorAgentId !== undefined || input.latest === true
    ? { ...(input.authorAgentId === undefined ? {} : { authorAgentId: input.authorAgentId }), latest: input.latest === true } : undefined;
  if (input.afterSequence !== undefined && input.cursor !== undefined) throw new RuntimeError("INVALID_INPUT", "Choose a Task sequence or a merged-history cursor, not both.", 400);
  if (input.afterSequence !== undefined && selection !== undefined) {
    throw new RuntimeError("INVALID_INPUT", "Use cursor paging for selected history; afterSequence reads the unfiltered sequence space of one Task.", 400);
  }
  const taskOnly = input.afterSequence !== undefined;
  const newestFirst = selection?.latest === true;
  const page = taskOnly ? null : history.read(input.taskId, limit, newestFirst ? "desc" : "asc", input.cursor ?? "start", selection);
  const coverage = page?.history ?? history.coverage(input.taskId, true);
  let messages: readonly DesktopTaskMessage[] = page?.messages ?? taskMessagePage(statements, input.taskId, messageSequenceValue(input.afterSequence, "After sequence") ?? 0, limit);
  const envelope = { schemaVersion: "scr.task-messages/v2", taskId: input.taskId, history: coverage,
    ...(selection === undefined ? {} : { selection }), nextAfterSequence: null, nextCursor: null };
  messages = boundedMessagePage(messages, MAX_TASK_MESSAGE_PAGE_BYTES - Buffer.byteLength(JSON.stringify(envelope, null, 2), "utf8"), newestFirst);
  const boundary = newestFirst ? messages[0] : messages.at(-1);
  const more = boundary !== undefined && (taskOnly
    ? statements.prepare("SELECT 1 FROM task_messages WHERE task_id = ? AND sequence > ? LIMIT 1").get(input.taskId, boundary.sequence) !== undefined
    : page!.hasMore || messages.length < page!.messages.length);
  return { schemaVersion: "scr.task-messages/v2", taskId: input.taskId, history: coverage, messages,
    ...(selection === undefined ? {} : { selection }),
    nextAfterSequence: taskOnly && more ? boundary!.sequence : null,
    nextCursor: !taskOnly && more ? boundary!.historyCursor! : null };
}

export function readTaskDetail(statements: TaskStatementCache, task: DesktopTaskSummary, history: TaskMergedHistory,
  summaries: TaskContextSummaries, related: (id: string) => readonly DesktopTaskRelatedConversation[],
  messageLimit: number, beforeSequence?: number | string, participants: readonly import("@sovereign/control-plane-contract").TaskParticipant[] = []): DesktopTaskDetail {
  const limit = Math.max(1, Math.min(messageLimit, MAX_MESSAGES));
  const sourceIds = history.sourceIds(task.id);
  const merged = typeof beforeSequence === "string" || beforeSequence === undefined && sourceIds.length > 1;
  const page = merged ? history.read(task.id, limit, "desc", typeof beforeSequence === "string" ? beforeSequence : "start") : null;
  const coverage = page?.history ?? (sourceIds.length > 1 ? history.coverage(task.id, true) : undefined);
  const before = merged ? null : messageSequenceValue(beforeSequence as number | undefined, "Before sequence");
  if (before === 0) throw new RuntimeError("INVALID_INPUT", "Before sequence must be positive.", 400);
  const latest = page?.messages ?? (statements.prepare(`
    SELECT * FROM task_messages WHERE task_id = ? AND (? IS NULL OR sequence < ?) ORDER BY sequence DESC LIMIT ?
  `).all(task.id, before, before, limit) as unknown as MessageRow[]).map(messageFromRow).reverse();
  const included = coverage?.sourceTaskIds ?? [task.id];
  const contextSummaries = included.flatMap(id => summaries.list(id)).sort((a, b) => a.endedAt.localeCompare(b.endedAt) || a.taskId.localeCompare(b.taskId) || a.id.localeCompare(b.id));
  const conversations = new Map<string, DesktopTaskRelatedConversation>();
  for (const id of included) for (const conversation of related(id)) {
    const previous = conversations.get(conversation.url);
    if (!previous || previous.lastUsedAt < conversation.lastUsedAt) conversations.set(conversation.url, conversation);
  }
  const relatedConversations = [...conversations.values()].sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
  let messages: readonly DesktopTaskMessage[] = latest;
  while (true) {
    const detail: DesktopTaskDetail = {
      task, messages, ...(participants.length === 0 ? {} : { participants }), messagesTruncated: (coverage?.messageCount ?? task.messageCount) > messages.length,
      // These fields never invent a sequence spanning more than one source.
      oldestMessageSequence: merged ? null : messages[0]?.sequence ?? null,
      newestMessageSequence: merged ? null : messages.at(-1)?.sequence ?? null,
      ...(coverage === undefined ? {} : { history: coverage }),
      ...(relatedConversations.length === 0 ? {} : { relatedConversations }),
    };
    if (Buffer.byteLength(JSON.stringify(detail, null, 2), "utf8") <= MAX_TASK_DETAIL_BYTES) return summaries.fitDetail(detail, contextSummaries, MAX_TASK_DETAIL_BYTES);
    if (messages.length <= 1) throw new RuntimeError("POLICY_DENIED", "One task detail response exceeds the bounded control-plane size.", 409);
    const trimmed = boundedMessagePage(messages, Math.floor(MAX_TASK_DETAIL_BYTES / 2), true);
    messages = trimmed.length < messages.length ? trimmed : messages.slice(Math.ceil(messages.length / 2));
  }
}
