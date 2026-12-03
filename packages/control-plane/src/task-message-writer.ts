import { randomUUID } from "node:crypto";
import type { DesktopTaskAttachmentReference, DesktopTaskMessage, DesktopTaskMessageRole } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";
import { messageFromRow, type MessageRow } from "./task-registry-model.js";
import type { TaskStatementCache } from "./task-statement-cache.js";

export interface TaskMessageAppendInput {
  readonly taskId: string;
  readonly role: DesktopTaskMessageRole;
  readonly content: string;
  readonly agentId: string | null;
  readonly agentName: string | null;
  readonly createdAt: string;
  readonly attachments?: readonly DesktopTaskAttachmentReference[];
  readonly requestId?: string;
  readonly blocks?: readonly import("@sovereign/control-plane-contract").TaskReplyBlock[];
}
/** Caller owns the transaction, including retention and attachment publication. */
export function appendTaskMessage(statements: TaskStatementCache, input: TaskMessageAppendInput): DesktopTaskMessage {
  const next = statements.prepare("SELECT next_message_sequence AS sequence FROM tasks WHERE id = ?")
    .get(input.taskId) as { readonly sequence: number } | undefined;
  if (next === undefined) throw new RuntimeError("TASK_NOT_FOUND", "Unknown task: " + input.taskId, 404);
  if (!Number.isSafeInteger(next.sequence) || next.sequence < 1 || next.sequence >= Number.MAX_SAFE_INTEGER) {
    throw new RuntimeError("POLICY_DENIED", "Task conversation sequence capacity is exhausted.", 409);
  }
  const row: MessageRow = {
    id: randomUUID(), task_id: input.taskId, sequence: next.sequence, role: input.role,
    agent_id: input.agentId, agent_name: input.agentName, content: input.content,
    reply_blocks_json: JSON.stringify(input.blocks ?? []),
    attachments_json: JSON.stringify(input.attachments ?? []), request_id: input.requestId ?? null,
    created_at: input.createdAt, acknowledged_at: null,
  };
  statements.prepare("UPDATE tasks SET next_message_sequence = ? WHERE id = ?").run(next.sequence + 1, input.taskId);
  statements.prepare(
    "INSERT INTO task_messages(id, task_id, sequence, role, agent_id, agent_name, content, attachments_json, reply_blocks_json, request_id, created_at, acknowledged_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
  ).run(row.id, row.task_id, row.sequence, row.role, row.agent_id, row.agent_name, row.content,
    row.attachments_json!, row.reply_blocks_json!, row.request_id ?? null, row.created_at);
  return messageFromRow(row);
}
