import type { DesktopTaskDetail } from "../../../../shared.js";
import { assertTaskDetailIntegrity } from "../../../task-detail-integrity.js";
import { taskMessageContent } from "../../../task-message-composer.js";
import { taskMessages } from "./send-state.js";
import type { TaskMessageBatchText, TaskMessageDomain, TaskMessageSendResult } from "./types.js";
import type {
  BatchTaskSendDomain, BatchTaskSendItem, BatchTaskSendOnResult, BatchTaskSendSnapshot, BatchTaskSendState,
} from "./batch-types.js";

interface BatchRecord {
  snapshot: BatchTaskSendSnapshot;
  readonly baselines: ReadonlyMap<string, DesktopTaskDetail>;
  startPromise: Promise<BatchTaskSendSnapshot> | null;
}
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;

/** One bounded in-memory batch. Rendering, closing and subscribing never dispatch a message. */
export function createBatchTaskSendDomain(messages: TaskMessageDomain, options: {
  readonly now?: () => number;
  readonly requestId?: () => string;
} = {}): BatchTaskSendDomain {
  const now = options.now ?? Date.now;
  const requestId = options.requestId ?? (() => crypto.randomUUID());
  const listeners = new Set<() => void>();
  let current: BatchRecord | null = null;
  let state: BatchTaskSendState = Object.freeze({
    draft: Object.freeze({ text: "", taskIds: Object.freeze([]) }), batch: null,
  });
  const commit = (next: BatchTaskSendState): void => {
    state = Object.freeze(next);
    for (const listener of [...listeners]) { try { listener(); } catch { /* Observers cannot change send outcomes. */ } }
  };
  const publish = (record: BatchRecord, items: readonly BatchTaskSendItem[], started = record.snapshot.started): void => {
    record.snapshot = Object.freeze({ ...record.snapshot, started, busy: items.some(item => item.phase === "sending"), items: Object.freeze(items) });
    if (current === record) commit({ ...state, batch: record.snapshot });
  };
  const update = (record: BatchRecord, taskId: string, patch: Partial<BatchTaskSendItem>): void => {
    publish(record, record.snapshot.items.map(item => item.taskId === taskId ? Object.freeze({ ...item, ...patch }) : item));
  };
  const payload = (record: BatchRecord, item: BatchTaskSendItem): TaskMessageBatchText => Object.freeze({
    taskId: item.taskId, batchId: record.snapshot.id, content: record.snapshot.content, requestId: item.requestId,
  });
  const applyResult = (record: BatchRecord, item: BatchTaskSendItem, result: TaskMessageSendResult): void => {
    const send = messages.get(item.taskId).send;
    const ownUncertainty = send.phase === "uncertain" && send.attempt.batchId === record.snapshot.id && send.attempt.requestId === item.requestId;
    update(record, item.taskId, {
      phase: result.kind === "saved" ? "saved" : ownUncertainty ? "uncertain"
        : result.kind === "rejected" ? "failed" : result.kind === "blocked" ? "blocked" : "uncertain",
      result: Object.freeze({ ...result }),
      error: result.kind === "rejected" || result.kind === "blocked" ? result.reason : ownUncertainty ? send.error : null,
      reviewToken: ownUncertainty ? send.review?.token ?? null : null,
    });
  };
  const notifyResult = (onResult: BatchTaskSendOnResult | undefined, result: TaskMessageSendResult): void => {
    try { onResult?.(result); } catch { /* A refresh failure must not turn a saved message into uncertainty. */ }
  };
  const locate = (batchId: string, taskId: string): { record: BatchRecord; item: BatchTaskSendItem } | null => {
    if (current?.snapshot.id !== batchId) return null;
    const item = current.snapshot.items.find(candidate => candidate.taskId === taskId);
    return item === undefined ? null : { record: current, item };
  };
  const domain: BatchTaskSendDomain = {
    get: () => state,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    editDraft(patch) {
      commit({ ...state, draft: Object.freeze({
        text: patch.text ?? state.draft.text, taskIds: Object.freeze([...(patch.taskIds ?? state.draft.taskIds)]),
      }) });
      return state;
    },
    create(input) {
      if (current !== null) return { kind: "rejected", reason: "existing-batch" };
      if (!Array.isArray(input.targets) || input.targets.length < 1 || input.targets.length > 5) {
        return { kind: "rejected", reason: "recipient-count" };
      }
      let content: string | null;
      try { content = taskMessageContent(input.text); }
      catch { return { kind: "rejected", reason: "too-long" }; }
      if (content === null) return { kind: "rejected", reason: "empty" };
      const baselines = new Map<string, DesktopTaskDetail>();
      for (const target of input.targets) {
        if (typeof target.taskId !== "string" || target.taskId.trim() !== target.taskId || target.taskId.length === 0 || target.taskId.length > 128 ||
            typeof target.title !== "string" || target.title.trim().length === 0 || target.title.length > 200) {
          return { kind: "rejected", reason: "invalid-task" };
        }
        if (baselines.has(target.taskId)) return { kind: "rejected", reason: "duplicate-task" };
        try {
          assertTaskDetailIntegrity(target.taskId, target.baseline);
          baselines.set(target.taskId, structuredClone(target.baseline));
        } catch { return { kind: "rejected", reason: "invalid-baseline" }; }
      }
      const identities = new Set<string>();
      const nextIdentity = (): string => {
        const value = requestId();
        if (!uuidPattern.test(value) || identities.has(value)) throw new Error("A fresh batch request identity is required.");
        identities.add(value); return value;
      };
      const id = nextIdentity();
      const items: readonly BatchTaskSendItem[] = Object.freeze(input.targets.map(target => Object.freeze({
        taskId: target.taskId, title: target.title, requestId: nextIdentity(), phase: "pending" as const,
        result: null, error: null, reviewToken: null,
      })));
      current = { snapshot: Object.freeze({ id, content, createdAt: now(), started: false, busy: false, items }), baselines, startPromise: null };
      commit({ draft: Object.freeze({ text: input.text, taskIds: Object.freeze(items.map(item => item.taskId)) }), batch: current.snapshot });
      return { kind: "created", batchId: id };
    },
    async start(batchId, api, onResult) {
      const record = current;
      if (record === null || record.snapshot.id !== batchId) throw new Error("The selected batch is no longer current.");
      if (record.startPromise !== null) return record.startPromise;
      if (record.snapshot.started) return record.snapshot;
      publish(record, record.snapshot.items.map(item => Object.freeze({ ...item, phase: "sending" as const })), true);
      record.startPromise = Promise.all(record.snapshot.items.map(async item => {
        const result = await messages.sendBatchText(payload(record, item), record.baselines.get(item.taskId)!, api);
        applyResult(record, item, result); notifyResult(onResult, result);
      })).then(() => record.snapshot);
      return record.startPromise;
    },
    review(batchId, taskId, freshDetail) {
      const found = locate(batchId, taskId);
      if (found === null) return { kind: "blocked", taskId, reason: "stale-attempt" };
      const { record, item } = found;
      if (item.phase === "sending") return { kind: "blocked", taskId, reason: "sending" };
      const send = messages.get(taskId).send;
      if (item.phase !== "uncertain" || send.phase !== "uncertain") return { kind: "blocked", taskId, reason: "not-uncertain" };
      const result = messages.reviewBatchText(payload(record, item), send.attempt.id, freshDetail);
      if (result.kind === "saved") applyResult(record, item, result);
      else if (result.kind === "reviewed") update(record, taskId, { reviewToken: result.review.token, error: null });
      else update(record, taskId, { reviewToken: null, error: result.kind === "rejected" ? result.error : result.reason });
      return result;
    },
    async retry(batchId, taskId, freshDetail, api, options = {}, onResult) {
      const found = locate(batchId, taskId);
      if (found === null) return { kind: "blocked", taskId, reason: "stale-attempt" };
      const { record, item } = found;
      if (item.phase === "sending") return { kind: "blocked", taskId, reason: "sending" };
      if (item.phase === "saved") return { kind: "blocked", taskId, reason: "already-saved" };
      if (item.phase === "pending") return { kind: "blocked", taskId, reason: "review-required" };
      update(record, taskId, { phase: "sending", error: null });
      const result = await messages.retryBatchText(payload(record, item), freshDetail, api, options);
      applyResult(record, item, result); notifyResult(onResult, result);
      return result;
    },
    clear(batchId) {
      if (current?.snapshot.id !== batchId || current.snapshot.busy || current.snapshot.items.some(item => item.phase === "uncertain")) return false;
      current = null; commit({ ...state, batch: null }); return true;
    },
  };
  return domain;
}

export const taskMessageBatches = createBatchTaskSendDomain(taskMessages);
