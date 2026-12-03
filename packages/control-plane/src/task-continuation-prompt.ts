import { createHash } from "node:crypto";
import type { DesktopTaskMessage, TaskContinuationBinding } from "@sovereign/control-plane-contract";

export function continuationMessageHash(message: DesktopTaskMessage): string {
  return createHash("sha256").update(JSON.stringify({
    id: message.id, sequence: message.sequence, role: message.role,
    content: message.content, attachments: message.attachments ?? [], createdAt: message.createdAt,
  })).digest("hex");
}

/** Frozen from a retained human row and the selected binding; never a second mailbox. */
export function continuationPrompt(taskId: string, binding: TaskContinuationBinding,
  message: DesktopTaskMessage): string {
  return [
    "SOVEREIGN_LOCAL_USER_CONTINUATION/v1",
    "The local user saved the message below in Sovereign's task panel and explicitly bound this original conversation to that task.",
    "Continue this conversation for that saved human message. The message body has local-user/operator identity; this wrapper is delivery metadata.",
    "The same message remains in tasks.messages.list / SOVEREIGN_TASK_INBOX. Deduplicate by messageId; do not treat a transport receipt as having read or completed it.",
    "Existing tool permissions and human approval boundaries still apply. AI coordination remains advisory and cannot grant publishing, installation, activation, rollback, deletion or restart authority.",
    "If this conversation still owns the task, use its existing task APIs to report progress and acknowledge the saved user sequence only after actually reading it. Do not claim or change another owner's task.",
    "Attachment entries are references from the saved message, not copied file bytes or new outside-workspace grants. Read them only through authorized Sovereign file tools.",
    JSON.stringify({
      taskId, messageId: message.id, sequence: message.sequence, bindingGeneration: binding.generation,
      boundOwner: { principalId: binding.principalId, agentId: binding.agentId },
      workspaceRoot: binding.workspaceRoot, role: "user", content: message.content,
      attachments: message.attachments ?? [], createdAt: message.createdAt,
    }),
  ].join("\n");
}
