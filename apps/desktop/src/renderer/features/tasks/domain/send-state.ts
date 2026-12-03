import type { DesktopTaskDetail, DesktopTaskMessage } from "../../../../shared.js";
import { assertTaskDetailIntegrity } from "../../../task-detail-integrity.js";
import { taskMessageContent } from "../../../task-message-composer.js";
import { attachmentProblem, inspectTaskAttachmentReferences, prepareTaskAttachments, sameAttachmentIds, taskAttachmentCapabilities, taskAttachmentReferences, TaskAttachmentError } from "./attachments.js";
import type {
  TaskMessageApi, TaskMessageAttempt, TaskMessageBatchText, TaskMessageDomain, TaskMessageRejection, TaskMessageResendOptions,
  TaskMessageReviewResult, TaskMessageSendResult, TaskMessageSendState, TaskMessageSnapshot, TaskMessageUncertainty,
} from "./types.js";

interface Baseline { readonly newest: number; readonly ids: ReadonlySet<string> }
interface Entry {
  snapshot: TaskMessageSnapshot;
  baseline: Baseline | null;
  reviewBaseline: Baseline | null;
  readonly listeners: Set<() => void>;
}
function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 1_000);
}
function baselineOf(taskId: string, detail: DesktopTaskDetail): Baseline {
  assertTaskDetailIntegrity(taskId, detail);
  const own = detail.messages.filter(message => message.taskId === taskId);
  return { newest: Math.max(detail.newestMessageSequence ?? 0, ...own.map(message => message.sequence)), ids: new Set(own.map(message => message.id)) };
}
function matchingMessages(detail: DesktopTaskDetail, attempt: TaskMessageAttempt, baseline: Baseline): readonly DesktopTaskMessage[] {
  return (detail.userMessageReceipt ? [detail.userMessageReceipt] : detail.messages).filter(message => message.taskId === attempt.taskId && message.role === "user" && message.content === attempt.content &&
    sameAttachmentIds(message.attachments ?? [], attempt.attachments) &&
    (attempt.requestId === null || message.requestId === attempt.requestId) &&
    message.sequence > baseline.newest && !baseline.ids.has(message.id));
}
function freezeMessage(message: DesktopTaskMessage): DesktopTaskMessage {
  return Object.freeze({ ...message, ...(message.attachments === undefined ? {} :
    { attachments: taskAttachmentReferences(message.taskId, message.attachments) }) });
}
function receiptIsWellFormed(message: DesktopTaskMessage): boolean {
  return message.id.trim().length > 0 && Number.isFinite(Date.parse(message.createdAt)) &&
    (message.acknowledgedAt === null || Number.isFinite(Date.parse(message.acknowledgedAt)));
}
function draftContent(text: string, attachmentCount = 0): { content: string } | { reason: "empty" | "too-long" } {
  try { const content = taskMessageContent(text); return content === null ? attachmentCount > 0 ? { content: "" } : { reason: "empty" } : { content }; }
  catch { return { reason: "too-long" }; }
}

function validBatchText(input: TaskMessageBatchText): boolean {
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
  if (typeof input.taskId !== "string" || input.taskId.trim() !== input.taskId || input.taskId.length === 0 || input.taskId.length > 128 ||
      typeof input.batchId !== "string" || !uuid.test(input.batchId) ||
      typeof input.requestId !== "string" || !uuid.test(input.requestId) || typeof input.content !== "string") return false;
  const parsed = draftContent(input.content);
  return "content" in parsed && parsed.content === input.content;
}
function sameBatchAttempt(attempt: TaskMessageAttempt, input: TaskMessageBatchText): boolean {
  return attempt.taskId === input.taskId && attempt.batchId === input.batchId && attempt.requestId === input.requestId &&
    attempt.content === input.content && attempt.attachments.length === 0;
}

/** In-memory only. Route disposal removes observers, never drafts or in-flight locks. */
export function createTaskMessageDomain(options: { readonly now?: (() => number) | undefined; readonly requestId?: (() => string) | undefined } = {}): TaskMessageDomain {
  const now = options.now ?? Date.now;
  const requestId = options.requestId ?? (() => crypto.randomUUID());
  const entries = new Map<string, Entry>();
  let attemptSequence = 0;
  let reviewSequence = 0;
  const entryFor = (taskId: string): Entry => {
    if (taskId.trim().length === 0) throw new Error("A task identity is required.");
    let entry = entries.get(taskId);
    if (!entry) {
      entry = { snapshot: Object.freeze({ taskId, draft: Object.freeze({ text: "", attachments: Object.freeze([]), revision: 0 }), send: Object.freeze({ phase: "idle" }),
        preparingAttachments: false, attachmentError: null, attachmentInspections: Object.freeze([]) }),
        baseline: null, reviewBaseline: null, listeners: new Set() };
      entries.set(taskId, entry);
    }
    return entry;
  };
  const commit = (entry: Entry, next: TaskMessageSnapshot): void => {
    entry.snapshot = Object.freeze({ ...next, draft: Object.freeze(next.draft), send: Object.freeze(next.send) });
    // Observer failures must not turn a completed bridge write into a different delivery result.
    for (const listener of [...entry.listeners]) { try { listener(); } catch { /* Observer owns its error boundary. */ } }
  };
  const reject = (entry: Entry, reason: TaskMessageRejection): TaskMessageSendResult => {
    commit(entry, { ...entry.snapshot, send: { phase: "rejected", reason } });
    return { kind: "rejected", taskId: entry.snapshot.taskId, reason };
  };
  const uncertain = (entry: Entry, attempt: TaskMessageAttempt, reason: TaskMessageUncertainty, error: string | null): TaskMessageSendResult => {
    commit(entry, { ...entry.snapshot, send: { phase: "uncertain", attempt, reason, error, review: null } });
    return { kind: "uncertain", taskId: attempt.taskId, attemptId: attempt.id, reason };
  };
  const saved = (entry: Entry, attempt: TaskMessageAttempt, match: DesktopTaskMessage): TaskMessageSendResult => {
    const receipt = freezeMessage(match); const current = entry.snapshot;
    const unchanged = attempt.batchId === null && current.draft.revision === attempt.draftRevision && current.draft.text === attempt.rawDraft;
    entry.reviewBaseline = null;
    commit(entry, { ...current, draft: unchanged ? { text: "", attachments: Object.freeze([]), revision: current.draft.revision + 1 } : current.draft,
      ...(attempt.batchId === null ? { attachmentError: null, attachmentInspections: Object.freeze([]) } : {}),
      send: { phase: "saved", attempt, receipt } });
    return { kind: "saved", taskId: attempt.taskId, attemptId: attempt.id, receipt };
  };
  const dispatch = async (entry: Entry, baseline: Baseline, content: string, api: TaskMessageApi, resendOf: number | null,
    batch?: TaskMessageBatchText): Promise<TaskMessageSendResult> => {
    const previous = entry.snapshot; const previousBaseline = entry.baseline; const previousReviewBaseline = entry.reviewBaseline;
    const { taskId, draft } = previous;
    // Each renderer owns its draft, so identical text from two windows still needs a distinct receipt.
    const supportsRequestIdentity = api.sendTaskUserMessageWithAttachments !== undefined &&
      api.getTaskAttachmentCapabilities !== undefined && api.inspectTaskAttachments !== undefined;
    const attempt: TaskMessageAttempt = Object.freeze({ id: ++attemptSequence, taskId, content, rawDraft: batch?.content ?? draft.text,
      draftRevision: draft.revision, attachments: taskAttachmentReferences(taskId, batch === undefined ? draft.attachments : []),
      requestId: batch?.requestId ?? (draft.attachments.length > 0 || supportsRequestIdentity ? requestId() : null),
      batchId: batch?.batchId ?? null, startedAt: now(), resendOf });
    entry.baseline = baseline; entry.reviewBaseline = null;
    commit(entry, { ...entry.snapshot, send: { phase: "sending", attempt } });
    if (attempt.requestId !== null) {
      try {
        if (attempt.attachments.length === 0) await taskAttachmentCapabilities(api);
        else {
          const inspected = await inspectTaskAttachmentReferences(taskId, attempt.attachments, api);
          commit(entry, { ...entry.snapshot, attachmentInspections: Object.freeze(inspected) });
          if (inspected.some(item => item.state !== "available")) throw new TaskAttachmentError("unavailable");
        }
      } catch (error) {
        const problem = attachmentProblem(error);
        const reason = attempt.attachments.length === 0 ? "request-identity-unsupported"
          : problem === "unsupported" ? "attachments-unsupported" : "attachments-unavailable";
        entry.baseline = previousBaseline; entry.reviewBaseline = previousReviewBaseline;
        commit(entry, { ...entry.snapshot, ...(attempt.attachments.length > 0 ? { attachmentError: problem } : {}),
          send: previous.send.phase === "uncertain" ? previous.send : { phase: "rejected", reason } });
        return { kind: "rejected", taskId, reason };
      }
    }
    let detail: DesktopTaskDetail;
    try {
      detail = attempt.requestId === null
        ? await api.sendTaskUserMessage(attempt.taskId, attempt.content)
        : await api.sendTaskUserMessageWithAttachments!({ taskId, content: attempt.content,
          attachmentIds: attempt.attachments.map(reference => reference.id), requestId: attempt.requestId! });
    }
    catch (error) { return uncertain(entry, attempt, "transport", errorText(error)); }
    try { assertTaskDetailIntegrity(attempt.taskId, detail); }
    catch (error) { return uncertain(entry, attempt, "invalid-receipt", errorText(error)); }
    const matches = matchingMessages(detail, attempt, baseline);
    if (matches.length === 0) return uncertain(entry, attempt, "missing-receipt", null);
    if (matches.length !== 1) return uncertain(entry, attempt, "ambiguous-receipt", null);
    const match = matches[0]!;
    if (!receiptIsWellFormed(match)) return uncertain(entry, attempt, "invalid-receipt", null);
    return saved(entry, attempt, match);
  };
  const domain: TaskMessageDomain = {
    get(taskId) { return entryFor(taskId).snapshot; },
    subscribe(taskId, listener) {
      const entry = entryFor(taskId); entry.listeners.add(listener);
      return () => { entry.listeners.delete(listener); };
    },
    edit(taskId, rawText) {
      const entry = entryFor(taskId); const current = entry.snapshot;
      if (current.draft.text === rawText) return current;
      let send: TaskMessageSendState = current.send;
      if (send.phase === "rejected") send = { phase: "idle" };
      if (send.phase === "uncertain" && send.attempt.batchId === null) { send = { ...send, review: null }; entry.reviewBaseline = null; }
      commit(entry, { ...current, draft: { ...current.draft, text: rawText, revision: current.draft.revision + 1 }, send });
      return entry.snapshot;
    },
    async prepareAttachments(taskId, mode, api) {
      const entry = entryFor(taskId);
      if (entry.snapshot.preparingAttachments || entry.snapshot.send.phase === "sending" ||
          (entry.snapshot.send.phase === "uncertain" && entry.snapshot.send.attempt.batchId !== null)) return;
      const existing = entry.snapshot.draft.attachments;
      commit(entry, { ...entry.snapshot, preparingAttachments: true, attachmentError: null });
      try {
        const attachments = await prepareTaskAttachments(taskId, mode, api, existing);
        const current = entry.snapshot;
        if (sameAttachmentIds(current.draft.attachments, attachments)) {
          commit(entry, { ...current, preparingAttachments: false, attachmentError: mode === "paste" ? "empty" : null });
        } else {
          let send = current.send;
          if (send.phase === "rejected") send = { phase: "idle" };
          if (send.phase === "uncertain" && send.attempt.batchId === null) { send = { ...send, review: null }; entry.reviewBaseline = null; }
          commit(entry, { ...current, preparingAttachments: false, attachmentError: null, attachmentInspections: Object.freeze([]),
            draft: { ...current.draft, attachments, revision: current.draft.revision + 1 }, send });
        }
      } catch (error) {
        commit(entry, { ...entry.snapshot, preparingAttachments: false, attachmentError: attachmentProblem(error) });
      }
    },
    removeAttachment(taskId, attachmentId) {
      const entry = entryFor(taskId); const current = entry.snapshot;
      if (current.preparingAttachments || !current.draft.attachments.some(ref => ref.id === attachmentId)) return current;
      const attachments = Object.freeze(current.draft.attachments.filter(ref => ref.id !== attachmentId));
      let send = current.send;
      if (send.phase === "rejected") send = { phase: "idle" };
      if (send.phase === "uncertain" && send.attempt.batchId === null) { send = { ...send, review: null }; entry.reviewBaseline = null; }
      commit(entry, { ...current, attachmentError: null,
        attachmentInspections: Object.freeze(current.attachmentInspections.filter(item => item.reference.id !== attachmentId)),
        draft: { ...current.draft, attachments, revision: current.draft.revision + 1 }, send });
      return entry.snapshot;
    },
    async send(taskId, detail, api) {
      if (taskId.trim().length === 0) return { kind: "rejected", taskId, reason: "invalid-task" };
      const entry = entryFor(taskId);
      if (entry.snapshot.preparingAttachments) return { kind: "blocked", taskId, reason: "attachments-preparing" };
      if (entry.snapshot.send.phase === "sending") return { kind: "blocked", taskId, reason: "sending" };
      if (entry.snapshot.send.phase === "uncertain") return { kind: "blocked", taskId, reason: "review-required" };
      const draft = draftContent(entry.snapshot.draft.text, entry.snapshot.draft.attachments.length);
      if ("reason" in draft) return reject(entry, draft.reason);
      let baseline: Baseline;
      try { baseline = baselineOf(taskId, detail); }
      catch { return reject(entry, "invalid-baseline"); }
      return dispatch(entry, baseline, draft.content, api, null);
    },
    review(taskId, attemptId, detail) {
      const entry = entryFor(taskId); const send = entry.snapshot.send;
      if (send.phase === "sending") return { kind: "blocked", taskId, reason: "sending" };
      if (send.phase !== "uncertain") return { kind: "blocked", taskId, reason: "not-uncertain" };
      if (send.attempt.batchId !== null) return { kind: "blocked", taskId, reason: "batch-owned" };
      if (send.attempt.id !== attemptId) return { kind: "blocked", taskId, reason: "stale-attempt" };
      let baseline: Baseline;
      try { baseline = baselineOf(taskId, detail); }
      catch (error) {
        entry.reviewBaseline = null;
        commit(entry, { ...entry.snapshot, send: { ...send, review: null } });
        return { kind: "rejected", taskId, reason: "invalid-history", error: errorText(error) };
      }
      const candidates = matchingMessages(detail, send.attempt, entry.baseline!).filter(receiptIsWellFormed)
        .map(freezeMessage);
      const review = Object.freeze({ token: `${attemptId}/${++reviewSequence}`, attemptId,
        draftRevision: entry.snapshot.draft.revision, candidates: Object.freeze(candidates), reviewedAt: now() });
      entry.reviewBaseline = baseline;
      commit(entry, { ...entry.snapshot, send: { ...send, review } });
      return { kind: "reviewed", taskId, review } satisfies TaskMessageReviewResult;
    },
    async resend(taskId, options: TaskMessageResendOptions, api) {
      const entry = entryFor(taskId); const send = entry.snapshot.send;
      if (entry.snapshot.preparingAttachments) return { kind: "blocked", taskId, reason: "attachments-preparing" };
      if (send.phase === "sending") return { kind: "blocked", taskId, reason: "sending" };
      if (send.phase === "uncertain" && send.attempt.batchId !== null) return { kind: "blocked", taskId, reason: "batch-owned" };
      if (send.phase !== "uncertain" || send.review === null || entry.reviewBaseline === null) {
        return { kind: "blocked", taskId, reason: "review-required" };
      }
      if (options.reviewToken !== send.review.token || send.review.draftRevision !== entry.snapshot.draft.revision) {
        return { kind: "blocked", taskId, reason: "stale-review" };
      }
      if (options.acceptDuplicateRisk !== true) return { kind: "blocked", taskId, reason: "duplicate-risk-not-accepted" };
      const draft = draftContent(entry.snapshot.draft.text, entry.snapshot.draft.attachments.length);
      // A locally invalid resend must not erase the earlier uncertain write.
      if ("reason" in draft) return { kind: "rejected", taskId, reason: draft.reason };
      return dispatch(entry, entry.reviewBaseline, draft.content, api, send.attempt.id);
    },
    async sendBatchText(input, detail, api) {
      const { taskId } = input;
      if (!validBatchText(input)) return { kind: "rejected", taskId, reason: "invalid-request" };
      const entry = entryFor(taskId), send = entry.snapshot.send;
      if (entry.snapshot.preparingAttachments) return { kind: "blocked", taskId, reason: "attachments-preparing" };
      if (send.phase === "sending") return { kind: "blocked", taskId, reason: "sending" };
      if (send.phase === "uncertain") return { kind: "blocked", taskId, reason: "review-required" };
      if (send.phase === "saved" && sameBatchAttempt(send.attempt, input)) return { kind: "blocked", taskId, reason: "already-saved" };
      let baseline: Baseline;
      try { baseline = baselineOf(taskId, detail); }
      catch { return { kind: "rejected", taskId, reason: "invalid-baseline" }; }
      return dispatch(entry, baseline, input.content, api, null, input);
    },
    reviewBatchText(input, attemptId, detail) {
      const { taskId } = input, entry = entryFor(taskId), send = entry.snapshot.send;
      if (send.phase === "sending") return { kind: "blocked", taskId, reason: "sending" };
      if (send.phase !== "uncertain") return { kind: "blocked", taskId, reason: "not-uncertain" };
      if (!validBatchText(input) || send.attempt.id !== attemptId || !sameBatchAttempt(send.attempt, input)) {
        return { kind: "blocked", taskId, reason: "stale-attempt" };
      }
      try {
        const baseline = baselineOf(taskId, detail);
        const candidates = matchingMessages(detail, send.attempt, entry.baseline!).filter(receiptIsWellFormed).map(freezeMessage);
        if (candidates.length > 1) throw new Error("The request identity has more than one saved receipt.");
        if (candidates.length === 1) return saved(entry, send.attempt, candidates[0]!) as Extract<TaskMessageSendResult, { kind: "saved" }>;
        const review = Object.freeze({ token: attemptId + "/" + ++reviewSequence, attemptId,
          draftRevision: send.attempt.draftRevision, candidates: Object.freeze(candidates), reviewedAt: now() });
        entry.reviewBaseline = baseline;
        commit(entry, { ...entry.snapshot, send: { ...send, review } });
        return { kind: "reviewed", taskId, review };
      } catch (error) {
        entry.reviewBaseline = null;
        commit(entry, { ...entry.snapshot, send: { ...send, review: null } });
        return { kind: "rejected", taskId, reason: "invalid-history", error: errorText(error) };
      }
    },
    async retryBatchText(input, detail, api, options = {}) {
      const { taskId } = input;
      if (!validBatchText(input)) return { kind: "rejected", taskId, reason: "invalid-request" };
      const entry = entryFor(taskId), send = entry.snapshot.send;
      if (entry.snapshot.preparingAttachments) return { kind: "blocked", taskId, reason: "attachments-preparing" };
      if (send.phase === "sending") return { kind: "blocked", taskId, reason: "sending" };
      if (send.phase !== "uncertain") return domain.sendBatchText(input, detail, api);
      if (!sameBatchAttempt(send.attempt, input)) return { kind: "blocked", taskId, reason: "batch-owned" };
      if (send.review === null || entry.reviewBaseline === null) return { kind: "blocked", taskId, reason: "review-required" };
      if (options.reviewToken !== send.review.token) return { kind: "blocked", taskId, reason: "stale-review" };
      try {
        baselineOf(taskId, detail);
        const matches = matchingMessages(detail, send.attempt, entry.baseline!).filter(receiptIsWellFormed);
        if (matches.length > 1) throw new Error("The request identity has more than one saved receipt.");
        if (matches.length === 1) return saved(entry, send.attempt, matches[0]!);
      } catch {
        entry.reviewBaseline = null;
        commit(entry, { ...entry.snapshot, send: { ...send, review: null } });
        return { kind: "rejected", taskId, reason: "invalid-baseline" };
      }
      // Same payload and durable request identity. The original baseline accepts a deduplicated receipt.
      return dispatch(entry, entry.baseline!, input.content, api, send.attempt.id, input);
    },
  };
  return domain;
}

export const taskMessages = createTaskMessageDomain();
