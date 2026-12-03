import type { ConversationContinuationAttempt, ConversationContinuationResult, NativeConversationContinuationProvider } from "@sovereign/gateway/continuation";
import { sameContinuationTarget } from "./task-continuation-model.js";

export type TaskContinuationOutcome = ConversationContinuationResult | { readonly status: "unknown"; readonly transport: null; readonly attemptId: string; readonly reason: string };

const NOT_SENT_REASONS = new Set(["invalid-attempt", "cancelled", "busy", "interrupted", "not-running", "unpaired", "unsupported", "target-mismatch", "unavailable"]);
export function continuationUnknown(attempt: ConversationContinuationAttempt, reason: string): TaskContinuationOutcome {
  return { status: "unknown", attemptId: attempt.attemptId, transport: null, reason };
}
/** Do not turn an unverified provider response into permission to replay a send. */
export function checkedContinuationResult(value: unknown, attempt: ConversationContinuationAttempt,
  aiwebConfigured: boolean): TaskContinuationOutcome {
  try {
    if (value === null || typeof value !== "object") throw new Error("Invalid outcome");
    const result = value as ConversationContinuationResult;
    if (result.status === "definitelyNotSent" && NOT_SENT_REASONS.has(result.reason)) return result;
    if (result.status === "unknown" && result.attemptId === attempt.attemptId &&
        (result.transport === "native" || result.transport === "aiweb") && typeof result.reason === "string") {
      return { status: "unknown", attemptId: result.attemptId, transport: result.transport, reason: result.reason.slice(0, 500),
        ...(result.externalJobId === undefined ? {} : { externalJobId: result.externalJobId }) };
    }
    if (result.status !== "accepted") throw new Error("Invalid outcome");
    const receipt = result.receipt;
    const native = result.transport === "native" && receipt.evidence === "native-verified-target-tool-success";
    const aiweb = result.transport === "aiweb" && receipt.evidence === "aiweb-verified-job-manifest" &&
      aiwebConfigured && attempt.allowAiwebFallback && attempt.target.kind === "chatgpt" && attempt.target.hostId === null;
    if ((!native && !aiweb) || receipt.attemptId !== attempt.attemptId || !sameContinuationTarget(receipt.target, attempt.target) ||
        !Number.isFinite(Date.parse(receipt.acceptedAt))) throw new Error("Invalid receipt");
    return { status: "accepted", transport: result.transport, receipt: { ...receipt, target: { ...receipt.target } } };
  } catch { return continuationUnknown(attempt, "The provider did not return a verified delivery outcome."); }
}

/** Cancellation bounds the worker even if a faulty optional provider does not settle. */
export function invokeContinuationProvider(provider: NativeConversationContinuationProvider,
  attempt: ConversationContinuationAttempt, signal: AbortSignal, aiwebConfigured: boolean): Promise<TaskContinuationOutcome> {
  if (signal.aborted) return Promise.resolve({ status: "definitelyNotSent", reason: "cancelled" });
  return new Promise(resolve => {
    let settled = false;
    const finish = (result: TaskContinuationOutcome): void => {
      if (settled) return; settled = true; signal.removeEventListener("abort", abort); resolve(result);
    };
    const abort = (): void => finish(continuationUnknown(attempt, "The delivery was interrupted after its durable claim; its transport outcome is uncertain and will not be replayed."));
    signal.addEventListener("abort", abort, { once: true });
    try {
      void provider.sendOnce(attempt, { signal }).then(
        result => finish(checkedContinuationResult(result, attempt, aiwebConfigured)),
        () => finish(continuationUnknown(attempt, "The provider ended without a verified transport outcome; the delivery will not be replayed.")),
      );
    } catch { finish(continuationUnknown(attempt, "The provider ended without a verified transport outcome; the delivery will not be replayed.")); }
  });
}
