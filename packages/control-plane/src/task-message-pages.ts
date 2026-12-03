import type { DesktopTaskMessage } from "@sovereign/control-plane-contract";
import { boundedMessagePage, MAX_TASK_MESSAGE_PAGE_BYTES, messageFromRow, type MessageRow } from "./task-registry-model.js";
import type { TaskStatementCache } from "./task-statement-cache.js";

/** Caller owns authorization; ordinary history and the operator inbox share paging. */
export function taskMessagePage(statements: TaskStatementCache, taskId: string, afterSequence: number,
  limit: number, userOnly = false): readonly DesktopTaskMessage[] {
  const messages = (statements.prepare(`
    SELECT id, task_id, sequence, role, agent_id, agent_name, content, attachments_json, reply_blocks_json, request_id, created_at, acknowledged_at
    FROM task_messages WHERE task_id = ? ${userOnly ? "AND role = 'user'" : ""} AND sequence > ?
    ORDER BY sequence ASC LIMIT ?
  `).all(taskId, afterSequence, limit) as unknown as MessageRow[]).map(messageFromRow);
  return boundedMessagePage(messages, MAX_TASK_MESSAGE_PAGE_BYTES);
}
