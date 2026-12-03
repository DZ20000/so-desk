import type { DesktopTaskSummary, TaskContinuationBindInput, TaskContinuationListInput, TaskContinuationRetryInput,
  TaskContinuationStatus, TaskContinuationTargetPage, TaskContinuationUnbindInput } from "@sovereign/control-plane-contract";
import type { ConversationContinuationAttempt, NativeConversationContinuationProvider } from "@sovereign/gateway/continuation";
import { RuntimeError } from "@sovereign/runtime-core";
import type { TaskContinuationClaim } from "./task-continuation-queue.js";
import type { TaskContinuationStore } from "./task-continuation-store.js";
import { assertContinuationOwner, continuationGeneration, continuationIdentifier, continuationTarget, sameContinuationTarget } from "./task-continuation-model.js";
import { continuationPrompt } from "./task-continuation-prompt.js";
import { invokeContinuationProvider, continuationUnknown } from "./task-continuation-result.js";

export interface TaskContinuationServiceOptions {
  readonly store: TaskContinuationStore;
  readonly task: (id: string) => DesktopTaskSummary;
  readonly provider?: NativeConversationContinuationProvider;
  readonly providerForWorkspace?: (workspaceRoot: string) => NativeConversationContinuationProvider;
  readonly isAuthoritative: () => boolean;
  readonly mayDispatch?: () => Promise<boolean>;
  readonly aiwebFallbackConfigured?: boolean;
}
/** One optional consumer of committed human task messages, not a second inbox or scheduler service. */
export class TaskContinuationService {
  readonly #options: TaskContinuationServiceOptions;
  readonly #unsubscribe: () => void;
  readonly #unsubscribeState: () => void;
  #activationEpoch = Symbol("continuation-activation");
  #active = false;
  #closed = false;
  #scheduled = false;
  #working: Promise<void> | null = null;
  #timer: NodeJS.Timeout | null = null;
  #operation: { taskId: string; claim: TaskContinuationClaim; abort: AbortController } | null = null;
  constructor(options: TaskContinuationServiceOptions) {
    this.#options = options;
    this.#unsubscribe = options.store.subscribeHumanCommits(() => this.#wake());
    this.#unsubscribeState = options.store.subscribeTaskChanges(() => {
      const active = this.#operation;
      if (active !== null && !options.store.queue.canContinue(active.claim)) active.abort.abort();
    });
  }
  status(taskId: string): TaskContinuationStatus {
    const status = this.#options.store.status(continuationIdentifier(taskId, "Task id"), this.#eligible());
    return { ...status, aiwebFallbackConfigured: this.#options.aiwebFallbackConfigured === true };
  }
  async listTargets(input: TaskContinuationListInput): Promise<TaskContinuationTargetPage> {
    this.#options.task(continuationIdentifier(input.taskId, "Task id"));
    if (input.kind !== "chatgpt" && input.kind !== "codex") throw new RuntimeError("INVALID_INPUT", "Conversation kind is invalid.", 400);
    if (input.hostId !== undefined) continuationIdentifier(input.hostId, "Conversation host");
    if (input.cursor !== undefined && (typeof input.cursor !== "string" || input.cursor.length > 4096)) throw new RuntimeError("INVALID_INPUT", "Conversation cursor is invalid.", 400);
    if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100)) throw new RuntimeError("INVALID_INPUT", "Conversation page limit is invalid.", 400);
    if (!this.#hasProvider()) return { native: "unpaired", targets: [], nextCursor: null, reason: "Native continuation is not enabled for this runtime owner." };
    const page = await this.#provider(this.#options.task(input.taskId).projectRoot).listTargets(input.kind, {
      ...(input.hostId === undefined ? {} : { hostId: input.hostId }),
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      ...(input.limit === undefined ? {} : { limit: input.limit }), signal: AbortSignal.timeout(15_000),
    });
    return { ...page, targets: page.targets.filter(entry => entry.nativeRouteSupported !== false ||
      (input.kind === "chatgpt" && entry.target.kind === "chatgpt" && entry.target.hostId === null && this.#options.aiwebFallbackConfigured === true)) };
  }
  async bind(input: TaskContinuationBindInput): Promise<TaskContinuationStatus> {
    this.#requireActive();
    const taskId = continuationIdentifier(input.taskId, "Task id"), generation = continuationGeneration(input.expectedGeneration);
    const target = continuationTarget(input.target), snapshot = this.#options.task(taskId); assertContinuationOwner(snapshot);
    if (input.allowAiwebFallback !== undefined && typeof input.allowAiwebFallback !== "boolean") throw new RuntimeError("INVALID_INPUT", "AIWeb fallback choice is invalid.", 400);
    if (input.allowAiwebFallback === true && target.kind !== "chatgpt") throw new RuntimeError("INVALID_INPUT", "AIWeb fallback is available only for a bound ChatGPT conversation.", 400);
    const observed = await this.#provider(snapshot.projectRoot).inspectTarget(target, { signal: AbortSignal.timeout(15_000) });
    this.#requireActive();
    if (observed.native !== "ready" || observed.verified !== true || !sameContinuationTarget(observed.target, target)) {
      throw new RuntimeError("POLICY_DENIED", "The running native host could not verify this exact conversation. No binding was changed.", 409);
    }
    if (observed.routeSupported === false && !(target.kind === "chatgpt" && input.allowAiwebFallback === true && this.#options.aiwebFallbackConfigured === true)) {
      throw new RuntimeError("POLICY_DENIED", "The verified conversation has no supported native write route, and no explicitly enabled configured fallback applies. No binding was changed.", 409);
    }
    // Readonly identity verification may authorize a conditional ChatGPT fallback binding, never a native write.
    // A busy but verified target may be bound. Delivery readiness is checked separately.
    this.#options.store.bind(taskId, generation, snapshot, target, input.allowAiwebFallback === true);
    this.#cancelTask(taskId); return this.status(taskId);
  }
  unbind(input: TaskContinuationUnbindInput): TaskContinuationStatus {
    const taskId = continuationIdentifier(input.taskId, "Task id");
    this.#options.store.unbind(taskId, continuationGeneration(input.expectedGeneration));
    this.#cancelTask(taskId); return this.status(taskId);
  }
  retry(input: TaskContinuationRetryInput): TaskContinuationStatus {
    this.#requireActive();
    const taskId = continuationIdentifier(input.taskId, "Task id");
    this.#options.store.queue.retry(taskId, continuationIdentifier(input.userMessageId, "User message id"), continuationGeneration(input.expectedGeneration));
    this.#wake(); return this.status(taskId);
  }
  get activationEpoch(): symbol { return this.#activationEpoch; }
  activate(epoch = this.#activationEpoch): void {
    if (this.#closed || epoch !== this.#activationEpoch) return;
    this.#active = true; this.#wake();
  }
  suspend(): void {
    this.#activationEpoch = Symbol("continuation-activation");
    this.#active = false;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null; this.#operation?.abort.abort();
  }
  async close(): Promise<void> {
    this.#closed = true; this.suspend(); this.#unsubscribe(); this.#unsubscribeState(); await this.#working;
  }
  #eligible(): boolean {
    return this.#active && !this.#closed && this.#hasProvider() && this.#options.isAuthoritative();
  }
  #hasProvider(): boolean { return this.#options.provider !== undefined || this.#options.providerForWorkspace !== undefined; }
  #provider(workspaceRoot: string): NativeConversationContinuationProvider {
    return this.#options.providerForWorkspace?.(workspaceRoot) ?? this.#options.provider!;
  }
  #requireActive(): void {
    if (!this.#eligible()) throw new RuntimeError("POLICY_DENIED", "Conversation continuation requires the active authoritative runtime.", 409);
  }
  #cancelTask(taskId: string): void { if (this.#operation?.taskId === taskId) this.#operation.abort.abort(); }
  #wake(): void {
    if (!this.#eligible() || this.#scheduled || this.#working !== null) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (!this.#eligible() || this.#working !== null) return;
      this.#working = this.#drain().catch(() => { /* A durable claim remains uncertain and is never replayed. */ }).finally(() => {
        this.#working = null; this.#schedule();
      });
    });
  }
  #schedule(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    if (!this.#eligible()) return;
    const next = this.#options.store.queue.nextCheckAt();
    if (next === null) return;
    this.#timer = setTimeout(() => { this.#timer = null; this.#wake(); }, Math.max(0, Math.min(60_000, Date.parse(next) - Date.now())));
    this.#timer.unref();
  }
  async #drain(): Promise<void> {
    for (const candidate of this.#options.store.queue.due()) {
      if (!this.#eligible()) return;
      if ((await this.#options.mayDispatch?.()) === false) { this.suspend(); return; }
      if (!this.#eligible()) return;
      const claim = this.#options.store.queue.claim(candidate);
      if (claim === null) continue;
      const abort = new AbortController(); this.#operation = { taskId: claim.row.task_id, claim, abort };
      const timeout = setTimeout(() => abort.abort(), 60_000); timeout.unref();
      const attempt: ConversationContinuationAttempt = Object.freeze({
        attemptId: claim.attemptId, taskId: claim.row.task_id, userMessageId: claim.message.id,
        bindingGeneration: claim.binding.generation, target: Object.freeze({ ...claim.binding.target }),
        prompt: continuationPrompt(claim.row.task_id, claim.binding, claim.message),
        allowAiwebFallback: claim.binding.allowAiwebFallback && this.#options.aiwebFallbackConfigured === true,
      });
      try {
        if (!this.#eligible()) abort.abort();
        const result = await invokeContinuationProvider(this.#provider(claim.binding.workspaceRoot), attempt, abort.signal, this.#options.aiwebFallbackConfigured === true);
        this.#options.store.queue.finish(claim, result);
      } catch {
        this.#options.store.queue.finish(claim, continuationUnknown(attempt, "The claimed delivery ended without a verified transport outcome; it will not be replayed."));
      } finally { clearTimeout(timeout); this.#operation = null; }
    }
  }
}
