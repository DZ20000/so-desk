import type { DesktopTaskAttachmentInspection, DesktopTaskAttachmentReference, DesktopTaskDetail, DesktopTaskMessage, SovereignDesktopApi } from "../../../../shared.js";

import type { TaskAttachmentProblem } from "./attachments.js";

export type TaskMessageApi = Pick<SovereignDesktopApi, "sendTaskUserMessage" | "getTaskAttachmentCapabilities" |
  "chooseTaskAttachments" | "pasteTaskAttachments" | "inspectTaskAttachments" | "sendTaskUserMessageWithAttachments">;
export interface TaskMessageDraft { readonly text: string; readonly attachments: readonly DesktopTaskAttachmentReference[]; readonly revision: number }
export interface TaskMessageAttempt {
  readonly id: number;
  readonly taskId: string;
  readonly content: string;
  readonly rawDraft: string;
  readonly attachments: readonly DesktopTaskAttachmentReference[];
  readonly requestId: string | null;
  /** Batch attempts keep a separate immutable payload; the ordinary draft is never consumed. */
  readonly batchId: string | null;
  readonly draftRevision: number;
  readonly startedAt: number;
  readonly resendOf: number | null;
}
export type TaskMessageRejection = "empty" | "too-long" | "invalid-task" | "invalid-baseline" | "attachments-unsupported" | "attachments-unavailable" | "invalid-request" | "request-identity-unsupported";
export type TaskMessageUncertainty = "transport" | "invalid-receipt" | "missing-receipt" | "ambiguous-receipt";
export type TaskMessageBlock = "attachments-preparing" | "sending" | "review-required" | "stale-review" | "duplicate-risk-not-accepted" | "batch-owned" | "stale-attempt" | "already-saved";
export interface TaskMessageReview {
  readonly token: string;
  readonly attemptId: number;
  readonly draftRevision: number;
  readonly candidates: readonly DesktopTaskMessage[];
  readonly reviewedAt: number;
}
export type TaskMessageSendState =
  | { readonly phase: "idle" }
  | { readonly phase: "sending"; readonly attempt: TaskMessageAttempt }
  | { readonly phase: "saved"; readonly attempt: TaskMessageAttempt; readonly receipt: DesktopTaskMessage }
  | { readonly phase: "rejected"; readonly reason: TaskMessageRejection }
  | { readonly phase: "uncertain"; readonly attempt: TaskMessageAttempt; readonly reason: TaskMessageUncertainty;
      readonly error: string | null; readonly review: TaskMessageReview | null };
export interface TaskMessageSnapshot {
  readonly taskId: string;
  readonly draft: TaskMessageDraft;
  readonly send: TaskMessageSendState;
  readonly preparingAttachments: boolean;
  readonly attachmentError: TaskAttachmentProblem | null;
  readonly attachmentInspections: readonly DesktopTaskAttachmentInspection[];
}
export type TaskMessageSendResult =
  | { readonly kind: "saved"; readonly taskId: string; readonly attemptId: number; readonly receipt: DesktopTaskMessage }
  | { readonly kind: "uncertain"; readonly taskId: string; readonly attemptId: number; readonly reason: TaskMessageUncertainty }
  | { readonly kind: "rejected"; readonly taskId: string; readonly reason: TaskMessageRejection }
  | { readonly kind: "blocked"; readonly taskId: string; readonly reason: TaskMessageBlock };
export type TaskMessageReviewResult =
  | { readonly kind: "reviewed"; readonly taskId: string; readonly review: TaskMessageReview }
  | { readonly kind: "blocked"; readonly taskId: string; readonly reason: "sending" | "not-uncertain" | "stale-attempt" | "batch-owned" }
  | { readonly kind: "rejected"; readonly taskId: string; readonly reason: "invalid-history"; readonly error: string };
export interface TaskMessageResendOptions { readonly reviewToken: string; readonly acceptDuplicateRisk: true }
export interface TaskMessageBatchText {
  readonly batchId: string;
  readonly taskId: string;
  readonly content: string;
  readonly requestId: string;
}
export type TaskMessageBatchReviewResult = TaskMessageReviewResult | Extract<TaskMessageSendResult, { readonly kind: "saved" }>;
export interface TaskMessageDomain {
  get(taskId: string): TaskMessageSnapshot;
  subscribe(taskId: string, listener: () => void): () => void;
  edit(taskId: string, rawText: string): TaskMessageSnapshot;
  prepareAttachments(taskId: string, mode: "choose" | "paste", api: TaskMessageApi): Promise<void>;
  removeAttachment(taskId: string, attachmentId: string): TaskMessageSnapshot;
  send(taskId: string, baseline: DesktopTaskDetail, api: TaskMessageApi): Promise<TaskMessageSendResult>;
  review(taskId: string, attemptId: number, freshDetail: DesktopTaskDetail): TaskMessageReviewResult;
  resend(taskId: string, options: TaskMessageResendOptions, api: TaskMessageApi): Promise<TaskMessageSendResult>;
  sendBatchText(input: TaskMessageBatchText, baseline: DesktopTaskDetail, api: TaskMessageApi): Promise<TaskMessageSendResult>;
  reviewBatchText(input: TaskMessageBatchText, attemptId: number, freshDetail: DesktopTaskDetail): TaskMessageBatchReviewResult;
  retryBatchText(input: TaskMessageBatchText, freshDetail: DesktopTaskDetail, api: TaskMessageApi,
    options?: { readonly reviewToken?: string }): Promise<TaskMessageSendResult>;
}
