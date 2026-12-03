import {
  TASK_COORDINATION_PIGGYBACK_SCHEMA_VERSION,
  validateTaskCoordinationMessageCausality,
  type TaskCoordinationMessage,
  type TaskCoordinationPiggybackInbox,
} from "@sovereign/control-plane-contract";

import { TaskCoordinationOperatorView } from "./task-coordination-operator-view.js";
import {
  MESSAGE_TABLE, boundedLimit, conflict, isoTimestamp, pendingSql, responseBytes,
  recipientAddressMatches, recipientAddressSql,
  type CoordinationRow, type TaskCoordinationContext, type TaskIdentityRow,
} from "./task-coordination-store-core.js";
import { uniqueLiveTaskForSession } from "./task-session-scope.js";

export const MAX_COORDINATION_PIGGYBACK_MESSAGES = 8;
export const MAX_COORDINATION_PIGGYBACK_BYTES = 32 * 1024;

function trustedIdentifier(value: string | null | undefined): value is string {
  return typeof value === "string" && /^[^\s\u0000-\u001f\u007f]{1,160}$/u.test(value);
}

export class TaskCoordinationPiggybackStore extends TaskCoordinationOperatorView {
  /** Trusted Gateway callback only: never accepts a model-selected Task or Agent. */
  piggybackForSession(
    context: TaskCoordinationContext,
    limits: { readonly limit?: number; readonly maxBytes?: number; readonly fits?: (inbox: unknown) => boolean } = {},
  ): TaskCoordinationPiggybackInbox | null {
    if (!trustedIdentifier(context.sessionId) || !trustedIdentifier(context.principalId)) return null;
    const sessionId = context.sessionId;
    const principalId = context.principalId;
    const timestamp = isoTimestamp(context.now);
    const workspaceRoot = this.workspaceRoot(context);
    const limit = boundedLimit(limits.limit, MAX_COORDINATION_PIGGYBACK_MESSAGES,
      MAX_COORDINATION_PIGGYBACK_MESSAGES, "Coordination piggyback count");
    const maxBytes = boundedLimit(limits.maxBytes, MAX_COORDINATION_PIGGYBACK_BYTES,
      MAX_COORDINATION_PIGGYBACK_BYTES, "Coordination piggyback byte budget");
    let changed = false;
    const result = this.transaction(() => {
      const taskId = uniqueLiveTaskForSession(this.database, principalId, sessionId, timestamp);
      if (taskId === null) return null;
      const task = this.task(taskId);
      if (!this.taskWithinWorkspace(task, workspaceRoot)) return null;
      const where = `recipient_task_id = ? AND recipient_principal_id = ?
        AND delivery_mode = 'piggyback' AND ${pendingSql()}
        AND created_at <= ? AND COALESCE(read_at, delivered_at, created_at) <= ?`;
      const params = [task.id, principalId, timestamp, timestamp, timestamp];
      const pendingCount = (this.database.prepare(`SELECT COUNT(*) AS value FROM ${MESSAGE_TABLE}
        WHERE ${where}`).get(...params) as { readonly value: number }).value;
      if (pendingCount === 0) return null;
      const rows = this.database.prepare(`SELECT * FROM ${MESSAGE_TABLE} WHERE ${where}
        ORDER BY recipient_sequence LIMIT ?`).all(...params, limit) as unknown as CoordinationRow[];
      const selected: CoordinationRow[] = [];
      const messages: TaskCoordinationMessage[] = [];
      const build = (): TaskCoordinationPiggybackInbox => ({
        schemaVersion: TASK_COORDINATION_PIGGYBACK_SCHEMA_VERSION,
        advisory: true, taskId: task.id, sessionId, generatedAt: timestamp, messages,
        pendingCount: pendingCount - selected.filter((row) => row.requires_acknowledgement === 0).length,
        truncated: selected.length < pendingCount,
      });
      const withinBudget = (inbox: TaskCoordinationPiggybackInbox) =>
        responseBytes(inbox) <= maxBytes && (limits.fits?.(inbox) ?? true);
      if (!withinBudget(build())) return null;
      for (const row of rows) {
        const preview = this.mapMessage({
          ...row,
          delivered_at: row.delivered_at ?? timestamp,
          delivered_session_id: row.delivered_session_id ?? sessionId,
          delivered_agent_id: row.delivered_agent_id ?? task.agent_id,
          delivered_agent_name: row.delivered_agent_name ?? task.agent_name,
          read_at: row.read_at ?? timestamp,
        }, timestamp);
        validateTaskCoordinationMessageCausality(preview, timestamp);
        selected.push(row);
        messages.push(preview);
        if (!withinBudget(build())) {
          selected.pop();
          messages.pop();
          break;
        }
      }
      changed = this.markRead(selected, task, sessionId, timestamp);
      messages.splice(0, messages.length, ...selected.map((row) => this.mapMessage(this.message(row.id), timestamp)));
      const envelope = build();
      if (!withinBudget(envelope)) conflict("Coordination piggyback exceeds its response budget.");
      for (const message of messages) validateTaskCoordinationMessageCausality(message, timestamp);
      return envelope;
    });
    if (changed) {
      try { this.onChanged(); } catch { /* A subscriber cannot suppress committed delivery receipts. */ }
    }
    return result;
  }

  protected markRead(
    rows: readonly CoordinationRow[],
    task: TaskIdentityRow,
    sessionId: string,
    timestamp: string,
  ): boolean {
    let changed = false;
    for (const row of rows) {
      if (!recipientAddressMatches(row, task)) continue;
      const update = this.database
        .prepare(
          `
          UPDATE ${MESSAGE_TABLE}
          SET
            delivered_at = COALESCE(delivered_at, ?),
            delivered_session_id = COALESCE(delivered_session_id, ?),
            delivered_agent_id = COALESCE(delivered_agent_id, ?),
            delivered_agent_name = COALESCE(delivered_agent_name, ?),
            read_at = COALESCE(read_at, ?)
          WHERE id = ?
            AND ${recipientAddressSql()}
            AND cancelled_at IS NULL
            AND (expires_at IS NULL OR expires_at > ?)
            AND (delivered_at IS NULL OR read_at IS NULL)
        `,
        )
        .run(
          timestamp,
          sessionId,
          task.agent_id,
          task.agent_name,
          timestamp,
          row.id,
          timestamp,
        );
      changed = changed || update.changes > 0;
    }
    return changed;
  }

}
