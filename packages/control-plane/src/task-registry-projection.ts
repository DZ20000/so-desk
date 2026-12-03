import { taskExecutionProjection } from "./task-executions.js";
import { taskCoordinationPendingProjection } from "./task-coordination-store-core.js";
import { taskLatestReportProjection } from "./task-latest-report.js";
import { taskSessionLeaseProjection } from "./task-session-leases.js";

/** Shared by every TaskRow read. The coordination projection retains its one timestamp binding. */
export function taskRegistryProjection(taskAlias = "t"): string {
  const latestReport = taskLatestReportProjection(taskAlias);
  return `
    (SELECT COUNT(*) FROM task_messages m WHERE m.task_id = ${taskAlias}.id) AS message_count,
    (SELECT COUNT(*) FROM task_messages m
      WHERE m.task_id = ${taskAlias}.id AND m.role = 'user' AND m.sequence > ${taskAlias}.agent_ack_sequence
    ) AS unread_user_message_count,
    ${taskCoordinationPendingProjection(taskAlias)},
    ${taskSessionLeaseProjection(taskAlias)},
    ${taskExecutionProjection(taskAlias)},
    ${latestReport}`;
}
