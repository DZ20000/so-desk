import { assertTaskUnarchived } from "./task-organization.js";
import type { DatabaseSync } from "node:sqlite";
import type { DesktopTaskSummary, TaskContinuationBinding, TaskContinuationDispatch, TaskContinuationTarget } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";

export interface ContinuationBindingRow {
  readonly task_id: string; readonly generation: number; readonly enabled: number;
  readonly kind: "chatgpt" | "codex" | null; readonly thread_id: string | null; readonly host_id: string | null;
  readonly principal_id: string; readonly agent_id: string; readonly workspace_root: string;
  readonly allow_aiweb_fallback: number; readonly bound_at: string;
}
export interface ContinuationDispatchRow {
  readonly task_id: string; readonly user_message_id: string; readonly message_sequence: number;
  readonly binding_generation: number; readonly message_hash: string;
  readonly status: TaskContinuationDispatch["status"]; readonly attempt_id: string | null;
  readonly attempt_count: number; readonly automatic_checks: number; readonly next_check_at: string | null;
  readonly reason: string | null; readonly transport: "native" | "aiweb" | null; readonly receipt_json: string | null;
  readonly created_at: string; readonly updated_at: string;
}
export function continuationBinding(row: ContinuationBindingRow | undefined): TaskContinuationBinding | null {
  if (!row || row.enabled !== 1 || row.kind === null || row.thread_id === null) return null;
  return { generation: row.generation, target: { kind: row.kind, threadId: row.thread_id, hostId: row.host_id },
    principalId: row.principal_id, agentId: row.agent_id, workspaceRoot: row.workspace_root,
    allowAiwebFallback: row.allow_aiweb_fallback === 1, boundAt: row.bound_at };
}
export function continuationDispatch(row: ContinuationDispatchRow): TaskContinuationDispatch {
  return { userMessageId: row.user_message_id, sequence: row.message_sequence, bindingGeneration: row.binding_generation,
    status: row.status, attemptId: row.attempt_id, attemptCount: row.attempt_count, automaticChecks: row.automatic_checks,
    nextCheckAt: row.next_check_at, reason: row.reason, transport: row.transport,
    receipt: row.receipt_json === null ? null : JSON.parse(row.receipt_json) as TaskContinuationDispatch["receipt"],
    createdAt: row.created_at, updatedAt: row.updated_at };
}
export function continuationOwnerMatches(task: DesktopTaskSummary, binding: TaskContinuationBinding): boolean {
  return task.archivedAt == null && task.source !== "inferred" && task.agent.id === binding.agentId &&
    task.agent.principalId === binding.principalId && task.projectRoot === binding.workspaceRoot;
}
export function assertContinuationOwner(task: DesktopTaskSummary): void {
  assertTaskUnarchived(task);
  if (task.source === "inferred" || task.agent.id === null || task.agent.principalId === null) {
    throw new RuntimeError("POLICY_DENIED", "Choose a formal task with an assigned owner before binding a conversation.", 409);
  }
}
export function continuationIdentifier(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length < 1 || value.length > 256 || value.trim() !== value || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new RuntimeError("INVALID_INPUT", `${label} is invalid.`, 400);
  }
  return value;
}
export function continuationTarget(value: unknown): TaskContinuationTarget {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new RuntimeError("INVALID_INPUT", "Conversation target is invalid.", 400);
  const target = value as Record<string, unknown>;
  if (target.kind !== "chatgpt" && target.kind !== "codex") throw new RuntimeError("INVALID_INPUT", "Conversation kind is invalid.", 400);
  const threadId = continuationIdentifier(target.threadId, "Conversation thread");
  const hostId = target.hostId === null ? null : continuationIdentifier(target.hostId, "Conversation host");
  if ((target.kind === "chatgpt" && hostId !== null) || (target.kind === "codex" && hostId === null)) {
    throw new RuntimeError("INVALID_INPUT", "ChatGPT uses the local host; Codex requires the explicitly selected host.", 400);
  }
  return { kind: target.kind, threadId, hostId };
}
export function continuationGeneration(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) throw new RuntimeError("INVALID_INPUT", "Binding generation is invalid.", 400);
  return Number(value);
}
export function continuationTransaction<T>(database: DatabaseSync, action: () => T): T {
  database.exec("BEGIN IMMEDIATE;");
  try { const result = action(); database.exec("COMMIT;"); return result; }
  catch (error) { try { database.exec("ROLLBACK;"); } catch { /* Preserve the cause. */ } throw error; }
}
export function sameContinuationTarget(a: TaskContinuationTarget, b: TaskContinuationTarget): boolean {
  return a.kind === b.kind && a.threadId === b.threadId && a.hostId === b.hostId;
}
