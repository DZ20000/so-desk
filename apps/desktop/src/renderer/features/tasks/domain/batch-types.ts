import type { DesktopTaskDetail } from "../../../../shared.js";
import type { TaskMessageApi, TaskMessageReviewResult, TaskMessageSendResult } from "./types.js";

export interface BatchTaskSendDraft {
  readonly text: string;
  readonly taskIds: readonly string[];
}
export interface BatchTaskSendTarget {
  readonly taskId: string;
  readonly title: string;
  readonly baseline: DesktopTaskDetail;
}
export type BatchTaskSendPhase = "pending" | "sending" | "saved" | "failed" | "blocked" | "uncertain";
export interface BatchTaskSendItem {
  readonly taskId: string;
  readonly title: string;
  readonly requestId: string;
  readonly phase: BatchTaskSendPhase;
  readonly result: TaskMessageSendResult | null;
  readonly error: string | null;
  /** Only a fresh explicit review of this uncertain attempt can provide this token. */
  readonly reviewToken: string | null;
}
export interface BatchTaskSendSnapshot {
  readonly id: string;
  readonly content: string;
  readonly createdAt: number;
  readonly started: boolean;
  readonly busy: boolean;
  readonly items: readonly BatchTaskSendItem[];
}
export interface BatchTaskSendState {
  readonly draft: BatchTaskSendDraft;
  readonly batch: BatchTaskSendSnapshot | null;
}
export type BatchTaskSendCreateResult =
  | { readonly kind: "created"; readonly batchId: string }
  | { readonly kind: "rejected"; readonly reason: "existing-batch" | "recipient-count" | "duplicate-task" |
      "invalid-task" | "invalid-baseline" | "empty" | "too-long" };
export type BatchTaskSendReviewResult =
  | TaskMessageReviewResult
  | Extract<TaskMessageSendResult, { readonly kind: "saved" }>;
export type BatchTaskSendOnResult = (result: TaskMessageSendResult) => void;
export interface BatchTaskSendDomain {
  get(): BatchTaskSendState;
  subscribe(listener: () => void): () => void;
  editDraft(patch: Partial<BatchTaskSendDraft>): BatchTaskSendState;
  create(input: { readonly text: string; readonly targets: readonly BatchTaskSendTarget[] }): BatchTaskSendCreateResult;
  start(batchId: string, api: TaskMessageApi, onResult?: BatchTaskSendOnResult): Promise<BatchTaskSendSnapshot>;
  review(batchId: string, taskId: string, freshDetail: DesktopTaskDetail): BatchTaskSendReviewResult;
  retry(batchId: string, taskId: string, freshDetail: DesktopTaskDetail, api: TaskMessageApi,
    options?: { readonly reviewToken?: string }, onResult?: BatchTaskSendOnResult): Promise<TaskMessageSendResult>;
  /** Closing a view must not call clear. In-flight and uncertain batches cannot be discarded. */
  clear(batchId: string): boolean;
}
