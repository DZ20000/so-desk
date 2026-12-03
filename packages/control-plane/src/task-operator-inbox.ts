import type { DesktopTaskInbox } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";
import { taskMessagePage } from "./task-message-pages.js";
import { taskRegistryProjection } from "./task-registry-projection.js";
import { uniqueLiveTaskForSession } from "./task-session-scope.js";
import type { TaskStatementCache } from "./task-statement-cache.js";
import {
  TASK_INBOX_SCHEMA_VERSION, MAX_TOTAL_TASKS, MAX_TASK_DETAIL_BYTES,
  DEFAULT_TASK_INBOX_TASK_LIMIT, MAX_TASK_INBOX_TASK_LIMIT,
  DEFAULT_TASK_INBOX_MESSAGE_LIMIT, MAX_TASK_INBOX_MESSAGE_LIMIT,
  requiredText, normalizedInboxLimit, isoNow, taskFromRow, taskListItem, type TaskRow,
} from "./task-registry-model.js";

export class TaskOperatorInbox {
  constructor(private readonly statements: TaskStatementCache) {}

  forPrincipal(principalId: string, taskLimit?: number, messageLimit?: number): DesktopTaskInbox {
    return this.read(principalId, taskLimit, messageLimit);
  }

  /** Automatic delivery is a read, never a Task claim, lease renewal or ACK.
   * A transport shared by multiple Tasks is ambiguous and receives no inbox. */
  forSession(principalId: string, sessionId: string, _workspaceRoot: string, messageLimit?: number,
    fits?: (inbox: unknown) => boolean): DesktopTaskInbox | null {
    const taskId = uniqueLiveTaskForSession(this.statements, principalId, sessionId, isoNow());
    if (taskId === null) return null;
    return this.read(principalId, 1, messageLimit, taskId, fits);
  }

  private read(principalId: string, taskLimitValue?: number, messageLimitValue?: number, taskId: string | null = null,
    fits?: (inbox: unknown) => boolean): DesktopTaskInbox {
    const normalizedPrincipal = requiredText(principalId, "Principal id", 160);
    const taskLimit = normalizedInboxLimit(taskLimitValue, DEFAULT_TASK_INBOX_TASK_LIMIT,
      MAX_TASK_INBOX_TASK_LIMIT, "Task inbox task limit");
    const messageLimit = normalizedInboxLimit(messageLimitValue, DEFAULT_TASK_INBOX_MESSAGE_LIMIT,
      MAX_TASK_INBOX_MESSAGE_LIMIT, "Task inbox message limit");
    const rows = this.statements.prepare(`
      SELECT t.*, p.name AS project_name, p.root AS project_root,
        ${taskRegistryProjection("t")}
      FROM tasks t
      JOIN task_projects p ON p.id = t.project_id
      WHERE t.principal_id = ? AND (? IS NULL OR t.id = ?)
        AND EXISTS (
          SELECT 1 FROM task_messages m
          WHERE m.task_id = t.id AND m.role = 'user' AND m.sequence > t.agent_ack_sequence
        )
      ORDER BY
        CASE t.status
          WHEN 'running' THEN 0
          WHEN 'planning' THEN 1
          WHEN 'queued' THEN 2
          WHEN 'waiting-user' THEN 3
          WHEN 'blocked' THEN 4
          ELSE 5
        END,
        t.updated_at DESC
      LIMIT ?
    `).all(isoNow(), normalizedPrincipal, taskId, taskId, MAX_TOTAL_TASKS) as unknown as TaskRow[];
    const eligible = rows.map(row => ({ task: taskFromRow(row), acknowledgedThrough: row.agent_ack_sequence }));
    const selected = eligible.slice(0, taskLimit);
    let entries = selected.map(({ task, acknowledgedThrough }) => ({
      projectId: task.projectId,
      projectName: task.projectName,
      projectRoot: task.projectRoot,
      task: taskListItem(task),
      pendingUserMessages: taskMessagePage(this.statements, task.id, acknowledgedThrough, messageLimit, true),
    }));
    let truncated = eligible.length > selected.length
      || entries.some(entry => entry.task.unreadUserMessageCount > entry.pendingUserMessages.length);
    const totalPendingUserMessageCount = eligible.reduce((total, { task }) => total + task.unreadUserMessageCount, 0);
    const continuation = (): DesktopTaskInbox["nextCall"] => {
      if (fits === undefined || taskId === null || !truncated || selected.length === 0) return undefined;
      const after = entries[0]?.pendingUserMessages.at(-1)?.sequence ?? selected[0]!.acknowledgedThrough;
      const row = this.statements.prepare(
        "SELECT MIN(sequence) AS sequence FROM task_messages WHERE task_id = ? AND role = 'user' AND sequence > ?",
      ).get(taskId, after) as { sequence: number | null };
      return row.sequence === null ? undefined : {
        tool: "tasks.messages.list", arguments: { taskId, afterSequence: row.sequence - 1, limit: 1 },
      };
    };
    const build = (): DesktopTaskInbox => {
      const nextCall = continuation();
      return {
        schemaVersion: TASK_INBOX_SCHEMA_VERSION, generatedAt: isoNow(),
        totalPendingUserMessageCount, totalTaskCount: eligible.length, truncated, entries,
        ...(nextCall === undefined ? {} : { taskId: taskId!, nextCall }),
      };
    };
    let inbox = build();
    const withinBudget = () => Buffer.byteLength(JSON.stringify(inbox, null, 2), "utf8") <= MAX_TASK_DETAIL_BYTES
      && (fits?.(inbox) ?? true);
    while (entries.length > 1 && !withinBudget()) {
      entries = entries.slice(0, entries.length - 1);
      truncated = true;
      inbox = build();
    }
    while (entries.length === 1 && entries[0]!.pendingUserMessages.length > (fits === undefined ? 1 : 0)
      && !withinBudget()) {
      const entry = entries[0]!;
      entries = [{ ...entry, pendingUserMessages: entry.pendingUserMessages.slice(
        0, fits === undefined ? Math.max(1, Math.floor(entry.pendingUserMessages.length / 2)) : entry.pendingUserMessages.length - 1,
      ) }];
      truncated = true;
      inbox = build();
    }
    if (!withinBudget() && fits !== undefined && taskId !== null) {
      entries = []; truncated = totalPendingUserMessageCount > 0; inbox = build();
    }
    if (!withinBudget()) {
      throw new RuntimeError("POLICY_DENIED", "One task inbox entry exceeds the bounded control-plane size.", 409);
    }
    return inbox;
  }
}
