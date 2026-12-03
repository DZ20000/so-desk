import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { TaskEventCondition, TaskEventSnapshot } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";
import { MESSAGE_TABLE, pendingSql } from "./task-coordination-store-core.js";

interface Row {
  readonly status: TaskEventSnapshot["status"];
  readonly current_step: string;
  readonly progress_current: number | null;
  readonly progress_total: number | null;
  readonly progress_label: string | null;
  readonly steps_json: string;
  readonly agent_id: string | null;
  readonly agent_name: string | null;
  readonly principal_id: string | null;
  readonly last_activity_at: string | null;
  readonly last_activity_label: string | null;
  readonly last_user: number;
  readonly last_agent: number;
  readonly coordination_pending: number;
  readonly coordination_ordinal: number;
}
export interface TaskEventState {
  readonly snapshot: TaskEventSnapshot;
  readonly fingerprints: Readonly<Record<TaskEventCondition, string>>;
}
export function readTaskEventState(database: DatabaseSync, taskId: string): TaskEventState {
  const row = database.prepare(`SELECT t.*,
    COALESCE((SELECT MAX(sequence) FROM task_messages WHERE task_id = t.id AND role = 'user'), 0) AS last_user,
    COALESCE((SELECT MAX(sequence) FROM task_messages WHERE task_id = t.id AND role = 'assistant'), 0) AS last_agent,
    (SELECT COUNT(*) FROM ${MESSAGE_TABLE} WHERE recipient_task_id = t.id
      AND recipient_principal_id = t.principal_id AND ${pendingSql()}) AS coordination_pending,
    COALESCE((SELECT MAX(ordinal) FROM ${MESSAGE_TABLE} WHERE recipient_task_id = t.id
      AND recipient_principal_id = t.principal_id), 0) AS coordination_ordinal
    FROM tasks t WHERE t.id = ?`).get(new Date().toISOString(), taskId) as unknown as Row | undefined;
  if (row === undefined) throw new RuntimeError("TASK_NOT_FOUND", "Unknown task: " + taskId, 404);
  const snapshot: TaskEventSnapshot = {
    status: row.status, currentStep: row.current_step,
    progress: { current: row.progress_current, total: row.progress_total, label: row.progress_label },
    stepsRevision: createHash("sha256").update(row.steps_json).digest("hex"),
    lastUserSequence: row.last_user, lastAgentSequence: row.last_agent,
    messageSequence: Math.max(row.last_user, row.last_agent),
    coordinationPendingCount: row.coordination_pending, coordinationLastOrdinal: row.coordination_ordinal,
    activityAt: row.last_activity_at,
  };
  return { snapshot, fingerprints: {
    messages: JSON.stringify([row.last_user, row.last_agent]),
    status: JSON.stringify([row.status, row.agent_id, row.agent_name, row.principal_id]),
    progress: JSON.stringify([snapshot.progress, row.current_step, snapshot.stepsRevision]),
    activity: JSON.stringify([row.last_activity_at, row.last_activity_label]),
    coordination: JSON.stringify([row.coordination_pending, row.coordination_ordinal]),
  } };
}
