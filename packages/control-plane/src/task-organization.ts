import type { DesktopTaskOrganizationCommand, DesktopTaskOrganizationResult, DesktopTaskSummary, TaskOrganizationItem } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";
import { projectTaskExecution } from "@sovereign/control-plane-contract";
import type { TaskMergedHistory } from "./task-merged-history.js";
import { MAX_TASKS_PER_PROJECT, MAX_TOTAL_TASKS, TERMINAL_TASK_STATUSES, isoNow, requiredText } from "./task-registry-model.js";
import type { TaskStatementCache } from "./task-statement-cache.js";

interface Command {
  readonly mode: "preview" | "apply";
  readonly operation: "archive" | "restore" | "link" | "merge";
  readonly projectId: string;
  readonly taskIds: readonly string[] | null;
  readonly expected: ReadonlyMap<string, string>;
  readonly targetId: string | null;
}
interface OrganizationOptions {
  readonly history: TaskMergedHistory;
  readonly appendMergeContext: (source: DesktopTaskSummary, target: DesktopTaskSummary, now: string) => void;
  readonly task: (id: string) => DesktopTaskSummary;
  readonly transaction: <T>(operation: () => T) => T;
  readonly changed: () => void;
  readonly touchProject: (id: string, updatedAt: string) => void;
}
function invalid(message: string): never { throw new RuntimeError("INVALID_INPUT", message, 400); }
function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) invalid("Task organization input must be an object.");
  return value as Record<string, unknown>;
}
function identifier(value: unknown, label: string): string {
  if (typeof value !== "string") invalid(`${label} must be a string.`);
  return requiredText(value, label, 128);
}
function normalize(value: DesktopTaskOrganizationCommand): Command {
  const input = object(value);
  const { mode, operation } = input;
  if (mode !== "preview" && mode !== "apply") invalid("Task organization mode is invalid.");
  if (operation !== "archive" && operation !== "restore" && operation !== "link" && operation !== "merge") invalid("Task organization operation is invalid.");
  const projectId = identifier(input.projectId, "Project ID");
  const expected = new Map<string, string>();
  const reference = (value: unknown): string => {
    const ref = object(value), id = identifier(ref.taskId, "Task ID");
    expected.set(id, identifier(ref.expectedUpdatedAt, "Expected task version"));
    return id;
  };
  const values = mode === "apply" ? input.tasks : input.taskIds;
  let taskIds: string[] | null = null;
  if (values !== undefined) {
    if (!Array.isArray(values) || values.length === 0 || values.length > MAX_TASKS_PER_PROJECT) invalid("Select 1 through 200 task identities.");
    taskIds = values.map(value => mode === "apply" ? reference(value) : identifier(value, "Task ID"));
    if (new Set(taskIds).size !== taskIds.length) invalid("Task identities must not repeat.");
  } else if (mode !== "preview" || operation !== "archive") {
    invalid("This task organization operation requires explicit task identities.");
  }
  let targetId: string | null = null;
  if (operation === "link" || operation === "merge") {
    if (taskIds?.length !== 1) invalid("A task link requires exactly one source.");
    targetId = mode === "apply" ? reference(input.target) : identifier(input.targetTaskId, "Target task ID");
    if (targetId === taskIds[0]) invalid("A task cannot be linked to itself.");
  }
  return { mode, operation, projectId, taskIds, expected, targetId };
}

/** Organization does not transfer task ownership or authorize work. */
export function assertTaskUnarchived(task: DesktopTaskSummary): void {
  if (task.archivedAt == null) return;
  throw new RuntimeError("POLICY_DENIED", "This task is archived. Restore it explicitly before adding work or messages.", 409, {
    reason: task.mergedIntoTaskId == null ? "TASK_ARCHIVED" : "TASK_MERGED",
    taskId: task.id, mergedIntoTaskId: task.mergedIntoTaskId ?? null,
  });
}

/** One workbench-only command path; the caller supplies live execution facts, not authority to a Task. */
export class TaskOrganization {
  constructor(readonly statements: TaskStatementCache, readonly options: OrganizationOptions) {}

  run(input: DesktopTaskOrganizationCommand, hasActiveWork: (taskId: string) => boolean): DesktopTaskOrganizationResult {
    const command = normalize(input);
    const execute = (): DesktopTaskOrganizationResult => {
      if (this.statements.prepare("SELECT 1 FROM task_projects WHERE id = ?").get(command.projectId) === undefined) {
        throw new RuntimeError("TASK_NOT_FOUND", "The selected task project does not exist.", 404);
      }
      const ids = command.taskIds ?? (this.statements.prepare(
        "SELECT id FROM tasks WHERE project_id = ? AND archived_at IS NULL ORDER BY updated_at DESC, id",
      ).all(command.projectId) as unknown as { id: string }[]).map(row => row.id);
      const tasks = ids.map(id => this.options.task(id));
      if (tasks.some(task => task.projectId !== command.projectId)) invalid("Every source must belong to the selected project.");
      const target = command.targetId === null ? null : this.options.task(command.targetId);
      const all = target === null ? tasks : [...tasks, target];
      if (command.mode === "apply" && all.some(task => command.expected.get(task.id) !== task.updatedAt)) {
        throw new RuntimeError("STALE_HASH", "A selected task changed. Refresh the organization preview.", 409);
      }
      const observedAt = isoNow();
      const reasons = tasks.map(task => this.reasons(task, command.operation, observedAt, hasActiveWork));
      const targetReasons = target === null ? [] : this.targetReasons(tasks[0]!, target, command.operation);
      if (command.operation === "merge" && target !== null &&
        (projectTaskExecution(target.execution, Date.parse(observedAt))?.state === "running" || hasActiveWork(target.id))) targetReasons.push("active-work");
      if ((command.operation === "link" || command.operation === "merge") && targetReasons.length > 0) reasons[0]!.push(...targetReasons);
      if (command.operation === "restore") {
        const restoring = tasks.filter(task => task.archivedAt != null).length;
        const current = this.statements.prepare(
          "SELECT COUNT(*) AS total, SUM(CASE WHEN project_id = ? THEN 1 ELSE 0 END) AS project FROM tasks WHERE archived_at IS NULL",
        ).get(command.projectId) as { total: number; project: number | null };
        if (current.total + restoring > MAX_TOTAL_TASKS || (current.project ?? 0) + restoring > MAX_TASKS_PER_PROJECT) {
          for (const entry of reasons) entry.push("capacity-full");
        }
      }
      const eligibleTaskIds = tasks.filter((_, index) => reasons[index]!.length === 0).map(task => task.id);
      const item = (task: DesktopTaskSummary, blockers: readonly string[]): TaskOrganizationItem => ({
        ref: { taskId: task.id, expectedUpdatedAt: task.updatedAt }, title: task.title, status: task.status,
        archivedAt: task.archivedAt ?? null, mergedIntoTaskId: task.mergedIntoTaskId ?? null,
        agentId: task.agent.id, agentName: task.agent.name, eligible: blockers.length === 0, reasons: blockers,
      });
      if (command.mode === "apply") {
        if (eligibleTaskIds.length !== tasks.length) {
          throw new RuntimeError("POLICY_DENIED", "Some selected tasks cannot be organized. Refresh the preview.", 409, {
            tasks: tasks.map((task, index) => ({ taskId: task.id, reasons: reasons[index] })),
          });
        }
        // Organization writes always advance the existing CAS token, including same-millisecond commands.
        const updatedAt = new Date(Math.max(Date.parse(observedAt), ...all.map(task => Date.parse(task.updatedAt) + 1))).toISOString();
        for (const task of tasks) {
          const archivedAt = command.operation === "restore" ? null : task.archivedAt ?? updatedAt;
          const mergedInto = (command.operation === "link" || command.operation === "merge") ? target!.id : command.operation === "restore" ? null : task.mergedIntoTaskId ?? null;
          const result = this.statements.prepare(
            "UPDATE tasks SET archived_at = ?, merged_into_task_id = ?, updated_at = ? WHERE id = ? AND updated_at = ?",
          ).run(archivedAt, mergedInto, updatedAt, task.id, task.updatedAt);
          if (result.changes !== 1) throw new RuntimeError("STALE_HASH", "A selected task changed.", 409);
          if (command.operation === "restore") this.options.history.unlink(task.id);
          if (command.operation === "merge") this.options.history.link(task.id, target!.id, updatedAt);
        }
        if (command.operation === "merge") {
          const updated = this.statements.prepare("UPDATE tasks SET updated_at = ? WHERE id = ? AND updated_at = ?")
            .run(updatedAt, target!.id, target!.updatedAt);
          if (updated.changes !== 1) throw new RuntimeError("STALE_HASH", "The main task changed.", 409);
          this.options.appendMergeContext(tasks[0]!, target!, updatedAt);
        }
        if (tasks.length > 0) this.options.touchProject(command.projectId, updatedAt);
      }
      return {
        schemaVersion: "scr.task-organization/v1", mode: command.mode, operation: command.operation,
        projectId: command.projectId, observedAt, examinedTaskCount: all.length,
        eligibleTaskIds, appliedTaskIds: command.mode === "apply" ? eligibleTaskIds : [],
        items: all.map((task, index) => item(command.mode === "apply" ? this.options.task(task.id) : task,
          index < tasks.length ? reasons[index]! : targetReasons)),
      };
    };
    const result = command.mode === "apply" ? this.options.transaction(execute) : execute();
    if (result.appliedTaskIds.length > 0) this.options.changed();
    return result;
  }

  private reasons(task: DesktopTaskSummary, operation: Command["operation"], now: string, hasActiveWork: (id: string) => boolean): string[] {
    if (operation === "restore") return task.archivedAt == null ? ["not-archived"] : [];
    const reasons: string[] = [];
    if (operation === "archive" && task.archivedAt != null) reasons.push("already-archived");
    if ((operation === "link" || operation === "merge") && task.mergedIntoTaskId != null) reasons.push("already-linked");
    if (task.source === "inferred") reasons.push("inferred-activity");
    if (!TERMINAL_TASK_STATUSES.has(task.status)) reasons.push("not-terminal");
    if (task.unreadUserMessageCount > 0) reasons.push("pending-user-messages");
    if (this.statements.prepare(`
      SELECT 1 FROM task_coordination_v2_messages
      WHERE cancelled_at IS NULL AND (expires_at IS NULL OR expires_at > ?) AND (
        (recipient_task_id = ? AND read_at IS NULL) OR
        ((sender_task_id = ? OR recipient_task_id = ?) AND requires_acknowledgement = 1 AND acknowledged_at IS NULL AND replied_at IS NULL)
      ) LIMIT 1`).get(now, task.id, task.id, task.id) !== undefined) reasons.push("pending-coordination");
    if (this.statements.prepare(`
      SELECT 1 FROM task_agent_session_leases_v1
      WHERE task_id = ? AND agent_id = ? AND principal_id = ? AND closed_at_unix_ms IS NULL
        AND expires_at_unix_ms > ? LIMIT 1`).get(task.id, task.agent.id, task.agent.principalId, Date.parse(now)) !== undefined) {
      reasons.push("live-session");
    }
    const binding = this.statements.prepare(
      "SELECT enabled FROM task_continuation_bindings_v1 WHERE task_id = ? ORDER BY generation DESC LIMIT 1",
    ).get(task.id) as { enabled: number } | undefined;
    if (binding?.enabled === 1 || this.statements.prepare(`
      SELECT 1 FROM task_continuation_dispatches_v1 WHERE task_id = ? AND (
        status IN ('queued','claimed','unknown') OR (status = 'definitelyNotSent' AND next_check_at IS NOT NULL)
      ) LIMIT 1`).get(task.id) !== undefined) reasons.push("active-continuation");
    if (projectTaskExecution(task.execution, Date.parse(now))?.state === "running" || hasActiveWork(task.id) || this.statements.prepare(
      "SELECT 1 FROM task_tool_execution_evidence_v1 WHERE task_id = ? AND outcome = 'pending'",
    ).get(task.id) !== undefined) reasons.push("active-work");
    return reasons;
  }

  private targetReasons(source: DesktopTaskSummary, target: DesktopTaskSummary, operation: Command["operation"]): string[] {
    const reasons: string[] = [];
    if (target.source === "inferred") reasons.push("invalid-target");
    if (target.projectId !== source.projectId) reasons.push("different-project");
    if (target.agent.principalId !== source.agent.principalId) reasons.push("different-principal");
    if (target.mergedIntoTaskId != null) reasons.push("target-is-linked");
    if (operation === "merge" && target.archivedAt != null) reasons.push("target-archived");
    if (this.options.history.includes(source.id, target.id)) reasons.push("merge-cycle");
    return reasons;
  }
}
