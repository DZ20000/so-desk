import type { TaskSearchEvidence, TaskSearchMatch, TaskSearchMode } from "./task-query.js";
import type { DesktopTaskExecution } from "./task-execution.js";

export type DesktopTaskCategory =
  | "development"
  | "testing"
  | "build"
  | "research"
  | "maintenance"
  | "automation"
  | "other";

export type DesktopTaskStatus =
  | "queued"
  | "planning"
  | "running"
  | "waiting-user"
  | "blocked"
  | "succeeded"
  | "failed"
  | "cancelled";

export type DesktopTaskSource = "agent" | "inferred" | "user";
export type DesktopTaskAgentPresence =
  "online" | "stale" | "offline" | "unknown";
export type DesktopTaskMessageRole = "user" | "assistant" | "system";
export type DesktopTaskStepStatus =
  "pending" | "running" | "succeeded" | "failed" | "skipped";

export interface DesktopTaskProgress {
  readonly current: number | null;
  readonly total: number | null;
  readonly label: string | null;
}

export interface DesktopTaskStep {
  readonly id: string;
  readonly title: string;
  readonly status: DesktopTaskStepStatus;
  readonly updatedAt: string;
}

export interface DesktopTaskAgent {
  readonly id: string | null;
  readonly name: string | null;
  readonly principalId: string | null;
  readonly presence: DesktopTaskAgentPresence;
  readonly lastHeartbeatAt: string | null;
}

/** A bounded preview of a real retained assistant message, independent of the current owner. */
export interface DesktopTaskLatestReport {
  readonly messageId: string;
  readonly sequence: number;
  readonly agentId: string | null;
  readonly agentName: string | null;
  readonly createdAt: string;
  /** At most 360 UTF-16 code units; truncation never splits a surrogate pair. */
  readonly contentPreview: string;
}

export interface DesktopTaskSummary {
  readonly id: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly projectRoot: string;
  readonly title: string;
  readonly category: DesktopTaskCategory;
  readonly status: DesktopTaskStatus;
  readonly source: DesktopTaskSource;
  /** Absent on older hosts; organization never changes lifecycle status. */
  readonly archivedAt?: string | null;
  readonly mergedIntoTaskId?: string | null;
  readonly summary: string;
  readonly currentStep: string;
  readonly progress: DesktopTaskProgress;
  readonly steps: readonly DesktopTaskStep[];
  readonly agent: DesktopTaskAgent;
  /** Actual round evidence; null on historical Tasks without a verified execution. */
  readonly execution?: DesktopTaskExecution | null;
  /** Absent on older hosts; null when no retained assistant message exists. */
  readonly latestReport?: DesktopTaskLatestReport | null;
  readonly lastActivityLabel: string | null;
  readonly lastActivityAt: string | null;
  readonly unreadUserMessageCount: number;
  readonly coordinationPendingCount: number;
  readonly messageCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
}

export interface DesktopTaskListAgent {
  readonly id: string | null;
  readonly name: string | null;
  readonly presence: DesktopTaskAgentPresence;
  readonly lastHeartbeatAt: string | null;
}

export interface DesktopTaskListItem {
  readonly matchEvidence?: readonly TaskSearchEvidence[];
  readonly searchMatch?: TaskSearchMatch;
  readonly id: string;
  readonly title: string;
  readonly category: DesktopTaskCategory;
  readonly status: DesktopTaskStatus;
  readonly source: DesktopTaskSource;
  /** Absent on older hosts; organization never changes lifecycle status. */
  readonly archivedAt?: string | null;
  readonly mergedIntoTaskId?: string | null;
  readonly summaryPreview: string;
  readonly currentStep: string;
  readonly progress: DesktopTaskProgress;
  readonly agent: DesktopTaskListAgent;
  readonly execution?: DesktopTaskExecution | null;
  /** Absent on older hosts; null when no retained assistant message exists. */
  readonly latestReport?: DesktopTaskLatestReport | null;
  readonly lastActivityLabel: string | null;
  readonly lastActivityAt: string | null;
  readonly unreadUserMessageCount: number;
  readonly coordinationPendingCount: number;
  readonly messageCount: number;
  readonly updatedAt: string;
}

export type DesktopTaskProjectStatus =
  "active" | "attention" | "idle" | "completed";

export interface DesktopTaskProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly root: string;
  readonly status: DesktopTaskProjectStatus;
  readonly taskCount: number;
  readonly activeTaskCount: number;
  readonly attentionTaskCount: number;
  readonly onlineAgentCount: number;
  readonly updatedAt: string;
  readonly tasks: readonly DesktopTaskListItem[];
}

export interface DesktopTaskWorkspaceSearch {
  /** Omit or use "start" for the first stable creation-order page; continue with nextCursor. */
  readonly cursor?: string;
  readonly query: string;
  readonly searchMode?: TaskSearchMode;
}

export interface DesktopTaskWorkspaceSnapshot {
  /** Explicit history search uses a creation-order cursor. Sidebar snapshots retain offset paging. */
  readonly nextCursor?: string | null;
  readonly order?: "activity" | "created-desc";
  /** Present only when the host applied a retained-history search. */
  readonly search?: { readonly query: string; readonly searchMode: TaskSearchMode };
  readonly schemaVersion: "scr.task-workspace/v1";
  readonly generatedAt: string;
  readonly revision: number;
  readonly offset: number;
  readonly limit: number;
  readonly totalTaskCount: number;
  readonly totalProjectCount: number;
  readonly nextOffset: number | null;
  readonly projects: readonly DesktopTaskProjectSummary[];
}

export interface DesktopTaskAttachmentReference {
  readonly id: string;
  readonly taskId: string;
  readonly name: string;
  /** Display identity only. Read tools resolve the opaque id, never this path. */
  readonly path: string;
  readonly source: "file" | "clipboard-image";
  readonly scope: "workspace" | "single-file";
  readonly mediaType: string | null;
  readonly sizeBytes: number;
  readonly modifiedAt: string;
}

export interface DesktopTaskAttachmentInspection {
  readonly reference: DesktopTaskAttachmentReference;
  readonly state: "available" | "missing" | "changed" | "denied";
}

export interface DesktopTaskAttachmentCapabilities {
  readonly schemaVersion: "scr.task-attachments/v1";
  readonly maxAttachments: number;
  readonly maxClipboardImageBytes: number;
}

export interface DesktopTaskAttachmentBatch {
  readonly kind: "files" | "clipboard-image" | "empty";
  readonly attachments: readonly DesktopTaskAttachmentReference[];
}

export interface DesktopTaskUserMessageWithAttachmentsInput {
  readonly replyAnswer?: import("./task-reply.js").TaskReplyAnswer;
  readonly taskId: string;
  readonly content: string;
  readonly attachmentIds: readonly string[];
  /** A fresh request identity per immutable send attempt. */
  readonly requestId: string;
}

export interface DesktopTaskMessage {
  /** Read projection only: an opaque merged-history anchor, never an acknowledgement sequence. */
  readonly historyCursor?: string;
  readonly blocks?: readonly import("./task-reply.js").TaskReplyBlock[];
  readonly id: string;
  readonly taskId: string;
  readonly sequence: number;
  readonly role: DesktopTaskMessageRole;
  readonly agentId: string | null;
  readonly agentName: string | null;
  readonly content: string;
  /** Absent in older hosts and text-only records. */
  readonly attachments?: readonly DesktopTaskAttachmentReference[];
  readonly requestId?: string;
  readonly createdAt: string;
  readonly acknowledgedAt: string | null;
}

export interface DesktopTaskRelatedConversationInput {
  readonly kind: "codex" | "chatgpt";
  readonly url: string;
  readonly title: string;
}

const conversationUuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const codexConversationAddress = new RegExp("^codex://threads/(" + conversationUuid + ")/?$", "iu");
const chatgptConversationAddress = new RegExp("^https://chatgpt\\.com/(?:g/[a-z0-9-]+/)?c/(" + conversationUuid + ")/?(?:\\?[^\\s#]*)?(?:#[^\\s]*)?$", "iu");

/** Maps a supported conversation to its stable address, discarding URL decorations. */
export function canonicalTaskConversationUrl(kind: DesktopTaskRelatedConversationInput["kind"], url: string): string | undefined {
  if ((kind !== "codex" && kind !== "chatgpt") || /[\u0000-\u001f\u007f]/u.test(url)) return undefined;
  const match = (kind === "codex" ? codexConversationAddress : chatgptConversationAddress).exec(url.trim());
  if (match?.[1] === undefined) return undefined;
  const base = kind === "codex" ? "codex://threads/" : "https://chatgpt.com/c/";
  return base + match[1].toLowerCase();
}

export interface DesktopTaskRelatedConversation extends DesktopTaskRelatedConversationInput {
  readonly lastUsedAt: string;
}

/** Coverage describes this read only. Task counters and ACK sequences remain local to each source. */
export interface DesktopTaskHistory {
  readonly coverage: "task-only" | "merged";
  readonly sourceTaskIds: readonly string[];
  readonly availableSourceTaskIds: readonly string[];
  /** Changes only when the authorized set of sources changes; retained pages must then be reread. */
  readonly version: string;
  readonly messageCount: number;
  readonly unreadUserMessageCount: number;
}
export interface DesktopTaskMessagePage {
  /** Echoes author/latest selection. History counts continue to describe the full authorized source set. */
  readonly selection?: { readonly authorAgentId?: string; readonly latest: boolean };
  readonly schemaVersion: "scr.task-messages/v2";
  readonly taskId: string;
  readonly messages: readonly DesktopTaskMessage[];
  readonly history: DesktopTaskHistory;
  readonly nextAfterSequence: number | null;
  readonly nextCursor: string | null;
}
/** Same-time messages retain their source order, then use globally unique identity to break ties. */
export function compareTaskHistoryMessages(a: Pick<DesktopTaskMessage, "createdAt" | "taskId" | "sequence" | "id">,
  b: Pick<DesktopTaskMessage, "createdAt" | "taskId" | "sequence" | "id">): number {
  const compare = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0;
  return compare(a.createdAt, b.createdAt) || compare(a.taskId, b.taskId) || a.sequence - b.sequence || compare(a.id, b.id);
}

export interface DesktopTaskDetail {
  readonly elevationRequests?: readonly import("./elevation.js").ElevationRequestView[];
  readonly participants?: readonly import("./task-participants.js").TaskParticipant[];
  /** Exact saved user message, independent of the latest history window. */
  readonly userMessageReceipt?: DesktopTaskMessage;
  readonly history?: DesktopTaskHistory;
  readonly contextSummaries?: readonly DesktopTaskContextSummary[];
  readonly contextSummariesTruncated?: boolean;
  readonly replyAnswerReceipt?: { readonly sourceMessageId: string; readonly questionId: string; readonly optionId: string; readonly label: string; readonly messageId: string };
  readonly task: DesktopTaskSummary;
  readonly messages: readonly DesktopTaskMessage[];
  readonly messagesTruncated: boolean;
  readonly oldestMessageSequence: number | null;
  readonly newestMessageSequence: number | null;
  readonly relatedConversations?: readonly DesktopTaskRelatedConversation[];
}

export interface DesktopTaskContextSummary {
  readonly id: string;
  readonly taskId: string;
  readonly fromSequence: number | null;
  readonly throughSequence: number | null;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly activeDurationMs: number;
  readonly content: string;
  readonly createdAt: string;
}

export interface DesktopTaskContextSummaryRequest extends Omit<DesktopTaskContextSummary, "content" | "createdAt"> {
  readonly agentId: string;
}

export interface DesktopTaskSummaryMessages {
  readonly summary: DesktopTaskContextSummary;
  readonly taskId: string;
  readonly summaryId: string;
  readonly messages: readonly DesktopTaskMessage[];
  readonly nextAfterSequence: number | null;
}

export interface DesktopTaskCreateInput {
  readonly projectRoot?: string;
  readonly projectName?: string;
  readonly title: string;
  readonly category?: DesktopTaskCategory;
  readonly summary?: string;
  readonly status?: DesktopTaskStatus;
  readonly currentStep?: string;
  readonly progressCurrent?: number | null;
  readonly progressTotal?: number | null;
  readonly progressLabel?: string | null;
  readonly steps?: readonly DesktopTaskStep[];
  readonly agentId?: string;
  readonly agentName?: string;
  readonly idempotencyKey?: string;
  readonly relatedConversation?: DesktopTaskRelatedConversationInput;
}

export interface DesktopTaskUpdateInput {
  readonly taskId: string;
  readonly title?: string;
  readonly category?: DesktopTaskCategory;
  readonly status?: DesktopTaskStatus;
  readonly summary?: string;
  readonly currentStep?: string;
  readonly progressCurrent?: number | null;
  readonly progressTotal?: number | null;
  readonly progressLabel?: string | null;
  readonly steps?: readonly DesktopTaskStep[];
  readonly agentId: string;
  readonly agentName?: string;
}

export interface DesktopTaskUnassignInput {
  readonly taskId: string;
  readonly agentId: string;
  readonly agentName?: string;
}

export interface DesktopTaskClaimInput {
  readonly taskId: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly expectedCurrentAgentId?: string | null;
  readonly relatedConversation?: DesktopTaskRelatedConversationInput;
}

export interface DesktopTaskHeartbeatInput {
  readonly taskId: string;
  readonly agentId: string;
  readonly agentName?: string;
  readonly status?: Extract<
    DesktopTaskStatus,
    "planning" | "running" | "waiting-user" | "blocked"
  >;
  readonly currentStep?: string;
  readonly progressCurrent?: number | null;
  readonly progressTotal?: number | null;
  readonly progressLabel?: string | null;
  readonly acknowledgeThroughSequence?: number;
  readonly relatedConversation?: DesktopTaskRelatedConversationInput;
}

export interface DesktopTaskHeartbeatResult {
  readonly task: DesktopTaskSummary;
  readonly pendingUserMessages: readonly DesktopTaskMessage[];
}

export interface DesktopTaskInboxEntry {
  readonly projectId: string;
  readonly projectName: string;
  readonly projectRoot: string;
  readonly task: DesktopTaskListItem;
  readonly pendingUserMessages: readonly DesktopTaskMessage[];
}

export interface DesktopTaskInbox {
  readonly schemaVersion: "scr.task-inbox/v1";
  readonly generatedAt: string;
  readonly totalPendingUserMessageCount: number;
  readonly totalTaskCount: number;
  readonly truncated: boolean;
  readonly entries: readonly DesktopTaskInboxEntry[];
  /** Only session-scoped budgeted delivery: an explicit continuation is not an ACK. */
  readonly taskId?: string;
  readonly nextCall?: {
    readonly tool: "tasks.messages.list";
    readonly arguments: { readonly taskId: string; readonly afterSequence: number; readonly limit: number };
  };
}

export interface DesktopTaskInboxInput {
  readonly taskLimit?: number;
  readonly messageLimit?: number;
}

export interface DesktopTaskMessageInput {
  readonly blocks?: readonly import("./task-reply.js").TaskReplyInputBlock[];
  readonly taskId: string;
  readonly content: string;
  readonly agentId: string;
  readonly agentName?: string;
}

export interface DesktopTaskMessageListInput {
  /** Exact stored author identity; never grants access to another Task. */
  readonly authorAgentId?: string;
  /** Read the newest limit messages, in chronological order; nextCursor continues toward earlier messages. */
  readonly latest?: boolean;
  readonly taskId: string;
  /** Explicitly reads only this Task's sequence space, including on a merged main Task. */
  readonly afterSequence?: number;
  /** "start" or nextCursor reads the complete merged history; cannot combine with afterSequence. */
  readonly cursor?: string;
  readonly limit?: number;
}

export type { DesktopTaskArchiveFilter, DesktopTaskOrganizationCommand, DesktopTaskOrganizationResult, TaskOrganizationItem, TaskOrganizationRef } from "./task-organization.js";
