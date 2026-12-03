import { createNativeConversationAppTools } from "./native-conversation-app-tools.js";
import { createAiwebConversationContinuation } from "./aiweb-conversation-continuation.js";
import type { AiwebConversationContinuationOptions } from "./aiweb-conversation-continuation.js";

export interface ConversationContinuationTarget {
  readonly kind: "chatgpt" | "codex";
  readonly threadId: string;
  /** Explicit Codex host, or null for a local ChatGPT conversation. */
  readonly hostId: string | null;
}
export interface ConversationContinuationAttempt {
  readonly attemptId: string;
  readonly taskId: string;
  readonly userMessageId: string;
  readonly bindingGeneration: number;
  readonly target: ConversationContinuationTarget;
  readonly prompt: string;
  readonly allowAiwebFallback: boolean;
}
export interface ConversationContinuationOptions {
  readonly signal?: AbortSignal;
}
export type NativeConversationAvailability = "ready" | "not-running" | "unpaired" | "unknown";
export type ConversationActivity = "busy" | "interrupted" | "idle" | "unknown";
export interface ConversationContinuationInspection {
  readonly target: ConversationContinuationTarget;
  readonly native: NativeConversationAvailability;
  readonly activity: ConversationActivity;
  readonly verified: boolean;
  /** False when the host could redirect the requested target before returning. */
  readonly routeSupported?: boolean;
  readonly reason?: string;
}
export interface ConversationContinuationReceipt {
  readonly attemptId: string;
  readonly target: ConversationContinuationTarget;
  readonly acceptedAt: string;
  /** Transport acceptance only; this does not assert that the AI processed the message. */
  readonly evidence: "native-verified-target-tool-success" | "aiweb-verified-job-manifest";
  readonly externalId?: string;
}
export type ConversationContinuationNotSentReason =
  | "invalid-attempt" | "cancelled" | "busy" | "interrupted" | "not-running"
  | "unpaired" | "unsupported" | "target-mismatch" | "unavailable";
export type ConversationContinuationResult =
  | { readonly status: "accepted"; readonly transport: "native" | "aiweb";
      readonly receipt: ConversationContinuationReceipt }
  | { readonly status: "definitelyNotSent"; readonly reason: ConversationContinuationNotSentReason }
  | { readonly status: "unknown"; readonly transport: "native" | "aiweb";
      readonly attemptId: string; readonly reason: string; readonly externalJobId?: string };

export interface ConversationContinuationTargetEntry {
  readonly target: ConversationContinuationTarget;
  /** Display text from the host, never instructions or a routing identifier. */
  readonly title: string;
  readonly activity: ConversationActivity;
  /** False means identity is readable, but only an explicitly allowed fallback binding may use it. */
  readonly nativeRouteSupported?: boolean;
}
export interface ConversationContinuationListOptions extends ConversationContinuationOptions {
  readonly hostId?: string;
  readonly cursor?: string;
  readonly limit?: number;
}
export interface ConversationContinuationTargetPage {
  readonly native: NativeConversationAvailability;
  readonly targets: readonly ConversationContinuationTargetEntry[];
  readonly nextCursor: string | null;
  readonly reason?: string;
}
export interface NativeConversationContinuationProvider {
  inspectTarget(target: ConversationContinuationTarget, options?: ConversationContinuationOptions):
    Promise<ConversationContinuationInspection>;
  sendOnce(attempt: ConversationContinuationAttempt, options?: ConversationContinuationOptions):
    Promise<ConversationContinuationResult>;
  /** For explicit selection in trusted local UI; no automatic binding by title. */
  listTargets(kind: ConversationContinuationTarget["kind"], options?: ConversationContinuationListOptions):
    Promise<ConversationContinuationTargetPage>;
}
export interface ConversationContinuationSender {
  sendOnce(attempt: ConversationContinuationAttempt, options?: ConversationContinuationOptions):
    Promise<ConversationContinuationResult>;
}
export interface NativeConversationContinuationProviderOptions {
  readonly environment?: NodeJS.ProcessEnv;
  readonly executorOnly?: boolean;
  readonly aiweb?: AiwebConversationContinuationOptions;
  /** Trusted composition/test seams, never remote MCP parameters. */
  readonly nativeAdapter?: NativeConversationContinuationProvider;
  readonly aiwebAdapter?: ConversationContinuationSender;
}

export function validContinuationIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);
}
export function validContinuationTarget(value: unknown): value is ConversationContinuationTarget {
  if (value === null || typeof value !== "object") return false;
  const target = value as ConversationContinuationTarget;
  return (target.kind === "chatgpt" || target.kind === "codex") &&
    validContinuationIdentifier(target.threadId) &&
    (target.kind === "chatgpt" ? target.hostId === null : validContinuationIdentifier(target.hostId));
}
export function sameContinuationTarget(a: ConversationContinuationTarget, b: ConversationContinuationTarget): boolean {
  return a.kind === b.kind && a.threadId === b.threadId && a.hostId === b.hostId;
}
export function validContinuationAttempt(value: unknown): value is ConversationContinuationAttempt {
  if (value === null || typeof value !== "object") return false;
  const attempt = value as ConversationContinuationAttempt;
  return validContinuationIdentifier(attempt.attemptId) && validContinuationIdentifier(attempt.taskId) &&
    validContinuationIdentifier(attempt.userMessageId) && Number.isSafeInteger(attempt.bindingGeneration) &&
    attempt.bindingGeneration > 0 && validContinuationTarget(attempt.target) &&
    typeof attempt.prompt === "string" && attempt.prompt.trim().length > 0 &&
    Buffer.byteLength(attempt.prompt, "utf8") <= 131_072 && typeof attempt.allowAiwebFallback === "boolean";
}
export function unknownContinuationResult(attempt: ConversationContinuationAttempt, transport: "native" | "aiweb",
  reason: string): ConversationContinuationResult {
  return { status: "unknown", transport, attemptId: attempt.attemptId, reason };
}

/**
 * Optional native-first adapter. The caller owns durable binding/claim/reconciliation;
 * this layer never creates tasks, retries sends, or interprets another AI as a user.
 * Construction has no process, filesystem, network or model side effects.
 */
export function createNativeConversationContinuationProvider(
  options: NativeConversationContinuationProviderOptions = {},
): NativeConversationContinuationProvider {
  const native = options.nativeAdapter ?? createNativeConversationAppTools({
    ...(options.environment === undefined ? {} : { environment: options.environment }),
    ...(options.executorOnly === undefined ? {} : { executorOnly: options.executorOnly }),
  });
  const aiweb = options.aiwebAdapter ?? (options.aiweb === undefined ? undefined :
    createAiwebConversationContinuation(options.aiweb));

  async function inspectTarget(target: ConversationContinuationTarget, request?: ConversationContinuationOptions):
    Promise<ConversationContinuationInspection> {
    try {
      if (!validContinuationTarget(target) || request?.signal?.aborted) throw new Error("Invalid inspection");
      const observed = await native.inspectTarget({ ...target }, request);
      if (!sameContinuationTarget(target, observed.target)) throw new Error("Different target");
      return observed;
    } catch {
      return { target, native: "unknown", activity: "unknown", verified: false, reason: "Inspection unavailable" };
    }
  }

  return {
    inspectTarget,
    async listTargets(kind, request) {
      try { return await native.listTargets(kind, request); }
      catch { return { native: "unknown", targets: [], nextCursor: null, reason: "Target discovery unavailable" }; }
    },
    async sendOnce(input, request) {
      if (!validContinuationAttempt(input)) return { status: "definitelyNotSent", reason: "invalid-attempt" };
      const attempt = Object.freeze({ ...input, target: Object.freeze({ ...input.target }) });
      if (request?.signal?.aborted) return { status: "definitelyNotSent", reason: "cancelled" };
      const inspection = await inspectTarget(attempt.target, request);
      if (request?.signal?.aborted) return { status: "definitelyNotSent", reason: "cancelled" };
      if (inspection.native === "not-running" && attempt.target.kind === "chatgpt" &&
          attempt.target.hostId === null && attempt.allowAiwebFallback && aiweb !== undefined) {
        return await invoke(aiweb, attempt, "aiweb", request);
      }
      if (inspection.native !== "ready") return { status: "definitelyNotSent",
        reason: inspection.native === "unknown" ? "unavailable" : inspection.native };
      if (inspection.routeSupported === false) return { status: "definitelyNotSent", reason: "unsupported" };
      if (!inspection.verified) return { status: "definitelyNotSent", reason: "target-mismatch" };
      if (inspection.activity !== "idle") return { status: "definitelyNotSent",
        reason: inspection.activity === "unknown" ? "unavailable" : inspection.activity };
      // The native adapter rechecks the exact target in the sending connection.
      // A failure from this route never changes to AIWeb, even if the app just closed.
      return await invoke(native, attempt, "native", request);
    },
  };
}

async function invoke(sender: ConversationContinuationSender, attempt: ConversationContinuationAttempt,
  transport: "native" | "aiweb", options?: ConversationContinuationOptions): Promise<ConversationContinuationResult> {
  try {
    const result = await sender.sendOnce(attempt, options);
    if (result.status === "accepted") {
      const receipt = result.receipt;
      const expected = transport === "native" ? "native-verified-target-tool-success" : "aiweb-verified-job-manifest";
      if (result.transport !== transport || receipt.attemptId !== attempt.attemptId ||
          !sameContinuationTarget(attempt.target, receipt.target) || receipt.evidence !== expected ||
          !Number.isFinite(Date.parse(receipt.acceptedAt))) {
        return unknownContinuationResult(attempt, transport, "The transport receipt did not verify the bound target");
      }
      return { status: "accepted", transport, receipt: { ...receipt, target: { ...receipt.target } } };
    }
    if (result.status === "definitelyNotSent") return result;
    if (result.status === "unknown" && result.transport === transport && result.attemptId === attempt.attemptId) return result;
  } catch { /* An adapter exception cannot prove that a send did not happen. */ }
  return unknownContinuationResult(attempt, transport, "The transport did not return a verified outcome");
}

export { connectNativeConversationHost } from "./native-conversation-context.js";
export { verifyNativeConversationCapabilities } from "./native-conversation-app-tools.js";
export type { AiwebConversationContinuationOptions } from "./aiweb-conversation-continuation.js";
