import type { DesktopTaskMessageRole, DesktopTaskStatus, DesktopTaskSummary } from "@sovereign/control-plane-contract";
import type { TaskStatementCache } from "./task-statement-cache.js";

interface BusinessPatch {
  readonly status?: DesktopTaskStatus;
  readonly currentStep?: string;
  readonly progress?: DesktopTaskSummary["progress"];
  readonly title?: string;
  readonly category?: DesktopTaskSummary["category"];
  readonly summary?: string;
  readonly stepsJson?: string;
  readonly completedAt?: string | null;
}

/** Presence and acknowledgement receipts are separate from actual task/message changes. */
export function taskBusinessActivityLabel(current: DesktopTaskSummary, next: BusinessPatch): string | null {
  if ((next.status !== undefined && next.status !== current.status) ||
    (next.completedAt !== undefined && next.completedAt !== current.completedAt)) return "Task status: " + (next.status ?? current.status);
  if ((next.currentStep !== undefined && next.currentStep !== current.currentStep) ||
    (next.stepsJson !== undefined && next.stepsJson !== JSON.stringify(current.steps))) return "Task plan updated";
  if (next.progress !== undefined && (next.progress.current !== current.progress.current ||
    next.progress.total !== current.progress.total || next.progress.label !== current.progress.label)) return "Task progress updated";
  if ((next.title !== undefined && next.title !== current.title) || (next.category !== undefined && next.category !== current.category) ||
    (next.summary !== undefined && next.summary !== current.summary)) return "Task details updated";
  return null;
}

export function taskMessageActivityLabel(role: DesktopTaskMessageRole): string {
  return role === "user" ? "User message saved" : role === "assistant" ? "Agent message saved" : "Task event recorded";
}

/** Caller owns the mutation transaction. This records an event, never proof of Agent reading. */
export function recordTaskBusinessActivity(statements: TaskStatementCache, taskId: string, at: string, label: string): void {
  statements.prepare("UPDATE tasks SET last_activity_label = ?, last_activity_at = ?, updated_at = ? WHERE id = ?")
    .run(label, at, at, taskId);
}
