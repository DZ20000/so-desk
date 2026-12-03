import type { DatabaseSync } from "node:sqlite";
import type { DesktopTaskMessage, DesktopTaskSummary, TaskContinuationBinding, TaskContinuationStatus, TaskContinuationTarget } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";
import { initializeTaskContinuationSchema } from "./task-continuation-schema.js";
import { continuationMessageHash } from "./task-continuation-prompt.js";
import { TaskContinuationQueue } from "./task-continuation-queue.js";
import type { TaskRelatedConversations } from "./task-related-conversations.js";
import { assertContinuationOwner, continuationBinding, continuationDispatch, continuationOwnerMatches,
  continuationTransaction, type ContinuationBindingRow, type ContinuationDispatchRow } from "./task-continuation-model.js";

export class TaskContinuationStore {
  readonly queue: TaskContinuationQueue;
  readonly #database: DatabaseSync;
  readonly #task: (taskId: string) => DesktopTaskSummary;
  readonly #onChanged: () => void;
  readonly #relatedConversations: TaskRelatedConversations;
  readonly #humanListeners = new Set<() => void>();
  readonly #stateListeners = new Set<() => void>();
  constructor(database: DatabaseSync, task: (id: string) => DesktopTaskSummary, onChanged: () => void, relatedConversations: TaskRelatedConversations) {
    this.#database = database; this.#task = task; this.#onChanged = onChanged;
    this.#relatedConversations = relatedConversations;
    initializeTaskContinuationSchema(database);
    this.queue = new TaskContinuationQueue(database, task, id => this.binding(id), () => this.changed(), relatedConversations);
  }
  changed(): void { try { this.#onChanged(); } catch { /* A UI notification cannot undo a saved receipt. */ } }
  subscribeHumanCommits(listener: () => void): () => void {
    this.#humanListeners.add(listener); return () => { this.#humanListeners.delete(listener); };
  }
  subscribeTaskChanges(listener: () => void): () => void {
    this.#stateListeners.add(listener); return () => { this.#stateListeners.delete(listener); };
  }
  taskStateChanged(): void {
    for (const listener of this.#stateListeners) { try { listener(); } catch { /* Notification only. */ } }
  }
  humanCommitted(): void {
    for (const listener of this.#humanListeners) { try { listener(); } catch { /* Durable queue remains available. */ } }
  }
  #latest(taskId: string): ContinuationBindingRow | undefined {
    return this.#database.prepare("SELECT * FROM task_continuation_bindings_v1 WHERE task_id = ? ORDER BY generation DESC LIMIT 1")
      .get(taskId) as ContinuationBindingRow | undefined;
  }
  binding(taskId: string): TaskContinuationBinding | null { return continuationBinding(this.#latest(taskId)); }
  generation(taskId: string): number { return this.#latest(taskId)?.generation ?? 0; }
  status(taskId: string, authoritative: boolean): TaskContinuationStatus {
    const task = this.#task(taskId), row = this.#latest(taskId), binding = continuationBinding(row);
    const rows = this.#database.prepare("SELECT * FROM task_continuation_dispatches_v1 WHERE task_id = ? ORDER BY message_sequence DESC, binding_generation DESC LIMIT 20")
      .all(taskId) as unknown as ContinuationDispatchRow[];
    return { schemaVersion: "scr.task-continuation/v1", taskId, generation: row?.generation ?? 0, binding,
      availability: binding === null ? "unbound" : !continuationOwnerMatches(task, binding) ? "stale" : authoritative ? "ready" : "paused",
      aiwebFallbackConfigured: false, dispatches: rows.map(continuationDispatch) };
  }
  bind(taskId: string, expectedGeneration: number, snapshot: DesktopTaskSummary,
    target: TaskContinuationTarget, allowAiwebFallback: boolean): void {
    continuationTransaction(this.#database, () => {
      const task = this.#task(taskId); assertContinuationOwner(task);
      if (task.agent.id !== snapshot.agent.id || task.agent.principalId !== snapshot.agent.principalId || task.projectRoot !== snapshot.projectRoot) {
        throw new RuntimeError("STALE_HASH", "The task owner or workspace changed while the conversation was being verified.", 409);
      }
      const generation = this.#assertGeneration(taskId, expectedGeneration) + 1;
      if (!Number.isSafeInteger(generation)) throw new RuntimeError("POLICY_DENIED", "Binding generation capacity is exhausted.", 409);
      const boundAt = new Date().toISOString();
      this.#database.prepare(`INSERT INTO task_continuation_bindings_v1
        (task_id,generation,enabled,kind,thread_id,host_id,principal_id,agent_id,workspace_root,allow_aiweb_fallback,bound_at)
        VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`).run(taskId, generation, target.kind, target.threadId, target.hostId,
          task.agent.principalId!, task.agent.id!, task.projectRoot, allowAiwebFallback ? 1 : 0, boundAt);
      // A verified local selection is an association, not evidence of delivery or Agent activity.
      this.#relatedConversations.recordTarget(taskId, target, boundAt);
      this.#supersede(taskId, "binding-changed"); this.#pruneBindings(taskId);
    });
    this.changed();
  }
  unbind(taskId: string, expectedGeneration: number): void {
    this.#task(taskId);
    continuationTransaction(this.#database, () => {
      const generation = this.#assertGeneration(taskId, expectedGeneration), row = this.#latest(taskId);
      if (row === undefined || row.enabled === 0) return;
      if (!Number.isSafeInteger(generation + 1)) throw new RuntimeError("POLICY_DENIED", "Binding generation capacity is exhausted.", 409);
      this.#database.prepare(`INSERT INTO task_continuation_bindings_v1
        (task_id,generation,enabled,kind,thread_id,host_id,principal_id,agent_id,workspace_root,allow_aiweb_fallback,bound_at)
        VALUES (?, ?, 0, NULL, NULL, NULL, ?, ?, ?, 0, ?)`).run(taskId, generation + 1, row.principal_id, row.agent_id,
          row.workspace_root, new Date().toISOString());
      this.#supersede(taskId, "unbound"); this.#pruneBindings(taskId);
    });
    this.changed();
  }
  /** Must be called inside the same transaction as the actual local human message append. */
  enqueueHuman(task: DesktopTaskSummary, message: DesktopTaskMessage): void {
    const binding = this.binding(task.id);
    if (message.role !== "user" || message.taskId !== task.id || binding === null || !continuationOwnerMatches(task, binding)) return;
    const now = new Date().toISOString();
    this.#database.prepare(`INSERT OR IGNORE INTO task_continuation_dispatches_v1
      (task_id,user_message_id,message_sequence,binding_generation,message_hash,status,next_check_at,created_at,updated_at)
      VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?)`).run(task.id, message.id, message.sequence, binding.generation,
        continuationMessageHash(message), now, now, now);
  }
  #assertGeneration(taskId: string, expected: number): number {
    const current = this.generation(taskId);
    if (current !== expected) throw new RuntimeError("STALE_HASH", "The conversation binding changed. Refresh before changing it.", 409);
    return current;
  }
  #supersede(taskId: string, reason: string): void {
    this.#database.prepare(`UPDATE task_continuation_dispatches_v1 SET status = 'superseded', reason = ?, next_check_at = NULL, updated_at = ?
      WHERE task_id = ? AND status IN ('queued','definitelyNotSent')`).run(reason, new Date().toISOString(), taskId);
  }
  #pruneBindings(taskId: string): void {
    this.#database.prepare(`DELETE FROM task_continuation_bindings_v1 WHERE task_id = ? AND generation <
      (SELECT MAX(generation) FROM task_continuation_bindings_v1 WHERE task_id = ?) AND NOT EXISTS
      (SELECT 1 FROM task_continuation_dispatches_v1 d WHERE d.task_id = task_continuation_bindings_v1.task_id
        AND d.binding_generation = task_continuation_bindings_v1.generation)`).run(taskId, taskId);
  }
}
