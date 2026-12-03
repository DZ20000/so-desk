import type {
  TaskContinuationDispatch, TaskContinuationStatus, TaskContinuationTarget, TaskContinuationTargetPage,
} from "@sovereign/control-plane-contract";

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const integer = (value: unknown, minimum = 0): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;
const timestamp = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const identifier = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 256 &&
  value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);
const ownerText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const target = (value: unknown): value is TaskContinuationTarget => record(value) &&
  (value.kind === "chatgpt" || value.kind === "codex") && identifier(value.threadId) &&
  (value.kind === "chatgpt" ? value.hostId === null : identifier(value.hostId));

export function continuationTargetKey(value: TaskContinuationTarget): string {
  return JSON.stringify([value.kind, value.hostId, value.threadId]);
}
function validDispatch(value: TaskContinuationDispatch, status: TaskContinuationStatus): boolean {
  if (!record(value) || !identifier(value.userMessageId) || !integer(value.sequence, 1) ||
      !integer(value.bindingGeneration, 1) || value.bindingGeneration > status.generation ||
      !["queued", "claimed", "accepted", "definitelyNotSent", "unknown", "superseded"].includes(value.status) ||
      (value.attemptId !== null && !identifier(value.attemptId)) || !integer(value.attemptCount) ||
      !integer(value.automaticChecks) || (value.nextCheckAt !== null && !timestamp(value.nextCheckAt)) ||
      (value.reason !== null && typeof value.reason !== "string") ||
      ![null, "native", "aiweb"].includes(value.transport) || !timestamp(value.createdAt) || !timestamp(value.updatedAt)) return false;
  if (value.nextCheckAt !== null && value.status !== "queued" && value.status !== "definitelyNotSent") return false;
  if (["claimed", "accepted", "unknown"].includes(value.status) && value.attemptId === null) return false;
  if (value.status !== "accepted") return value.receipt === null;
  const receipt = value.receipt;
  if (!record(receipt) || value.attemptId === null || receipt.attemptId !== value.attemptId ||
      !target(receipt.target) || !timestamp(receipt.acceptedAt) ||
      (receipt.externalId !== undefined && !ownerText(receipt.externalId))) return false;
  if (value.transport === "native" ? receipt.evidence !== "native-verified-target-tool-success" :
      value.transport === "aiweb" ? receipt.evidence !== "aiweb-verified-job-manifest" || receipt.target.kind !== "chatgpt" : true) return false;
  // Old generations retain the target actually used then, even after a local rebind/unbind.
  return value.bindingGeneration !== status.generation || status.binding !== null &&
    continuationTargetKey(receipt.target) === continuationTargetKey(status.binding.target);
}

/** Reject malformed native responses before they can assert delivery or unlock a retry. */
export function validateContinuationStatus(taskId: string, status: TaskContinuationStatus): TaskContinuationStatus {
  if (!record(status) || status.schemaVersion !== "scr.task-continuation/v1" || status.taskId !== taskId ||
      !integer(status.generation) || !Array.isArray(status.dispatches) || status.dispatches.length > 20 ||
      !["ready", "unbound", "stale", "paused"].includes(status.availability) ||
      typeof status.aiwebFallbackConfigured !== "boolean") throw new Error("Invalid Task continuation status.");
  const binding = status.binding;
  if (binding === null ? status.availability !== "unbound" : !record(binding) || status.availability === "unbound" ||
      !integer(binding.generation, 1) || binding.generation !== status.generation || !target(binding.target) ||
      !ownerText(binding.principalId) || !ownerText(binding.agentId) || !ownerText(binding.workspaceRoot) ||
      typeof binding.allowAiwebFallback !== "boolean" || !timestamp(binding.boundAt)) {
    throw new Error("Invalid Task continuation binding.");
  }
  const seen = new Set<string>();
  for (const dispatch of status.dispatches) {
    if (!validDispatch(dispatch, status)) throw new Error("Invalid Task continuation dispatch or receipt.");
    const key = JSON.stringify([dispatch.userMessageId, dispatch.bindingGeneration]);
    if (seen.has(key)) throw new Error("Duplicate Task continuation dispatch.");
    seen.add(key);
  }
  return status;
}
export function validateContinuationTargets(kind: TaskContinuationTarget["kind"], page: TaskContinuationTargetPage): TaskContinuationTargetPage {
  if (!record(page) || !["ready", "not-running", "unpaired", "unknown"].includes(page.native) ||
      !Array.isArray(page.targets) || page.targets.length > 20 ||
      (page.nextCursor !== null && (typeof page.nextCursor !== "string" || page.nextCursor.length === 0))) {
    throw new Error("Invalid continuation target page.");
  }
  const seen = new Set<string>();
  for (const entry of page.targets) {
    if (!record(entry) || !target(entry.target) || entry.target.kind !== kind || typeof entry.title !== "string" || typeof entry.activity !== "string" ||
        (entry.nativeRouteSupported !== undefined && typeof entry.nativeRouteSupported !== "boolean") ||
        !["busy", "interrupted", "idle", "unknown"].includes(entry.activity)) throw new Error("Invalid continuation target identity.");
    const key = continuationTargetKey(entry.target);
    if (seen.has(key)) throw new Error("Duplicate continuation target.");
    seen.add(key);
  }
  return page;
}
