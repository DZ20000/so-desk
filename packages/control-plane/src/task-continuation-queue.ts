import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { DesktopTaskMessage, DesktopTaskSummary, TaskContinuationBinding, TaskContinuationDispatch } from "@sovereign/control-plane-contract";
import type { TaskContinuationOutcome } from "./task-continuation-result.js";
import { RuntimeError } from "@sovereign/runtime-core";
import { messageFromRow, type MessageRow } from "./task-registry-model.js";
import { continuationMessageHash } from "./task-continuation-prompt.js";
import { continuationOwnerMatches, continuationTransaction, type ContinuationDispatchRow } from "./task-continuation-model.js";
import type { TaskRelatedConversations } from "./task-related-conversations.js";

/** One scheduled head per Task/generation; uncertain or exhausted attempts do not block new user intent. */
const PENDING_HEAD = `FROM task_continuation_dispatches_v1 d
  WHERE d.status IN ('queued','definitelyNotSent') AND d.next_check_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM task_continuation_dispatches_v1 earlier
      WHERE earlier.task_id = d.task_id AND earlier.binding_generation = d.binding_generation
        AND earlier.message_sequence < d.message_sequence
        AND earlier.status IN ('queued','definitelyNotSent') AND earlier.next_check_at IS NOT NULL)`;
const RETRY_DELAYS = [1_000, 3_000, 10_000, 30_000, 60_000] as const;
const MAX_ATTEMPTS = 32;
export interface TaskContinuationClaim {
  readonly row: ContinuationDispatchRow;
  readonly attemptId: string;
  readonly message: DesktopTaskMessage;
  readonly binding: TaskContinuationBinding;
}

export class TaskContinuationQueue {
  constructor(readonly database: DatabaseSync, readonly task: (id: string) => DesktopTaskSummary,
    readonly binding: (id: string) => TaskContinuationBinding | null, readonly changed: () => void, readonly relatedConversations: TaskRelatedConversations) {}
  due(now = new Date().toISOString()): readonly ContinuationDispatchRow[] {
    return this.database.prepare(`SELECT d.* ${PENDING_HEAD}
      AND d.next_check_at <= ? ORDER BY d.created_at, d.message_sequence LIMIT 8`)
      .all(now) as unknown as ContinuationDispatchRow[];
  }
  nextCheckAt(): string | null {
    const row = this.database.prepare(`SELECT MIN(d.next_check_at) AS next_at ${PENDING_HEAD}`).get() as { next_at: string | null };
    return row.next_at;
  }
  canContinue(claim: TaskContinuationClaim): boolean {
    try { return typeof this.#eligible(claim.row) !== "string"; } catch { return false; }
  }
  claim(candidate: ContinuationDispatchRow): TaskContinuationClaim | null {
    let touched = false;
    const claimed = continuationTransaction(this.database, () => {
      const row = this.#row(candidate.task_id, candidate.user_message_id, candidate.binding_generation);
      if (!row || !this.#canQueue(row) || row.next_check_at === null || row.next_check_at > new Date().toISOString()) return null;
      const head = this.database.prepare(`SELECT d.user_message_id ${PENDING_HEAD} AND d.task_id = ? AND d.binding_generation = ?`)
        .get(row.task_id, row.binding_generation) as { user_message_id: string } | undefined;
      if (head?.user_message_id !== row.user_message_id) return null;
      const eligible = this.#eligible(row);
      if (typeof eligible === "string") { this.#supersede(row, eligible); touched = true; return null; }
      if (row.attempt_count >= MAX_ATTEMPTS) {
        this.#set(row, "definitelyNotSent", "attempt-limit", null); touched = true; return null;
      }
      const attemptId = randomUUID(), now = new Date().toISOString();
      this.database.prepare(`UPDATE task_continuation_dispatches_v1 SET status = 'claimed', attempt_id = ?,
        attempt_count = attempt_count + 1, automatic_checks = automatic_checks + 1, next_check_at = NULL,
        reason = NULL, updated_at = ? WHERE task_id = ? AND user_message_id = ? AND binding_generation = ?`)
        .run(attemptId, now, row.task_id, row.user_message_id, row.binding_generation);
      touched = true;
      return { row: { ...row, attempt_id: attemptId, attempt_count: row.attempt_count + 1,
        automatic_checks: row.automatic_checks + 1, status: "claimed" as const, updated_at: now }, attemptId, ...eligible };
    });
    if (touched) this.changed();
    return claimed;
  }
  finish(claim: TaskContinuationClaim, result: TaskContinuationOutcome): void {
    let touched = false;
    continuationTransaction(this.database, () => {
      const row = this.#row(claim.row.task_id, claim.row.user_message_id, claim.row.binding_generation);
      if (!row || row.status !== "claimed" || row.attempt_id !== claim.attemptId) return;
      let next: string | null = null;
      if (result.status === "definitelyNotSent" && (result.reason === "busy" || result.reason === "unavailable")) {
        const delay = RETRY_DELAYS[row.automatic_checks - 1];
        if (delay !== undefined && typeof this.#eligible(row) !== "string") next = new Date(Date.now() + delay).toISOString();
      }
      const reason = result.status === "accepted" ? null : result.reason.slice(0, 500);
      this.database.prepare(`UPDATE task_continuation_dispatches_v1 SET status = ?, next_check_at = ?, reason = ?,
        transport = ?, receipt_json = ?, updated_at = ? WHERE task_id = ? AND user_message_id = ? AND binding_generation = ?`)
        .run(result.status, next, reason, result.status === "definitelyNotSent" ? null : result.transport,
          result.status === "accepted" ? JSON.stringify(result.receipt) : null, new Date().toISOString(),
          row.task_id, row.user_message_id, row.binding_generation);
      if (result.status === "accepted") this.relatedConversations.recordTarget(row.task_id, result.receipt.target, result.receipt.acceptedAt);
      touched = true;
    });
    if (touched) this.changed();
  }
  retry(taskId: string, userMessageId: string, expectedGeneration: number): void {
    continuationTransaction(this.database, () => {
      const binding = this.binding(taskId);
      if (binding === null || binding.generation !== expectedGeneration) throw new RuntimeError("STALE_HASH", "Refresh the current conversation binding before retrying.", 409);
      const row = this.#row(taskId, userMessageId, expectedGeneration);
      if (!row || !this.#canQueue(row)) throw new RuntimeError("POLICY_DENIED", "Only a queued message or a verified unsent attempt can be retried; uncertain deliveries are never replayed.", 409);
      const eligible = this.#eligible(row);
      if (typeof eligible === "string") { this.#supersede(row, eligible); return; }
      if (row.attempt_count >= MAX_ATTEMPTS) throw new RuntimeError("POLICY_DENIED", "This message reached its bounded attempt limit.", 409);
      this.database.prepare(`UPDATE task_continuation_dispatches_v1 SET status = 'queued', automatic_checks = 0,
        next_check_at = ?, reason = NULL, updated_at = ? WHERE task_id = ? AND user_message_id = ? AND binding_generation = ?`)
        .run(new Date().toISOString(), new Date().toISOString(), taskId, userMessageId, expectedGeneration);
    });
    this.changed();
  }
  invalidatePending(taskId?: string): void {
    let changed = false;
    continuationTransaction(this.database, () => {
      const rows = (taskId === undefined
        ? this.database.prepare("SELECT * FROM task_continuation_dispatches_v1 WHERE status IN ('queued','definitelyNotSent')").all()
        : this.database.prepare("SELECT * FROM task_continuation_dispatches_v1 WHERE task_id = ? AND status IN ('queued','definitelyNotSent')").all(taskId)) as unknown as ContinuationDispatchRow[];
      for (const row of rows) {
        const eligible = this.#eligible(row);
        if (typeof eligible === "string") { this.#supersede(row, eligible); changed = true; }
      }
    });
    if (changed) this.changed();
  }
  #eligible(row: ContinuationDispatchRow): { binding: TaskContinuationBinding; message: DesktopTaskMessage } | string {
    const binding = this.binding(row.task_id);
    if (binding === null || binding.generation !== row.binding_generation) return "binding-changed";
    const task = this.task(row.task_id);
    if (!continuationOwnerMatches(task, binding)) return "owner-or-workspace-changed";
    const raw = this.database.prepare("SELECT * FROM task_messages WHERE task_id = ? AND id = ?").get(row.task_id, row.user_message_id) as MessageRow | undefined;
    if (raw === undefined || raw.role !== "user" || raw.sequence !== row.message_sequence) return "user-message-unavailable";
    const acknowledged = this.database.prepare("SELECT agent_ack_sequence AS sequence FROM tasks WHERE id = ?").get(row.task_id) as { sequence: number };
    if (raw.acknowledged_at !== null || acknowledged.sequence >= raw.sequence) return "user-message-acknowledged";
    const message = messageFromRow(raw);
    if (continuationMessageHash(message) !== row.message_hash) return "saved-message-changed";
    return { binding, message };
  }
  #canQueue(row: ContinuationDispatchRow): boolean { return row.status === "queued" || row.status === "definitelyNotSent"; }
  #row(taskId: string, messageId: string, generation: number): ContinuationDispatchRow | undefined {
    return this.database.prepare("SELECT * FROM task_continuation_dispatches_v1 WHERE task_id = ? AND user_message_id = ? AND binding_generation = ?")
      .get(taskId, messageId, generation) as ContinuationDispatchRow | undefined;
  }
  #set(row: ContinuationDispatchRow, status: TaskContinuationDispatch["status"], reason: string, next: string | null): void {
    this.database.prepare(`UPDATE task_continuation_dispatches_v1 SET status = ?, reason = ?, next_check_at = ?, updated_at = ?
      WHERE task_id = ? AND user_message_id = ? AND binding_generation = ?`).run(status, reason, next, new Date().toISOString(),
        row.task_id, row.user_message_id, row.binding_generation);
  }
  #supersede(row: ContinuationDispatchRow, reason: string): void { this.#set(row, "superseded", reason, null); }
}
