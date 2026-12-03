import type { TaskParticipantRequestInput, TaskParticipantManageInput, TaskParticipantCheckInInput } from "@sovereign/control-plane-contract";
import { z } from "zod";
import { defineTool, objectSchema, type RuntimeToolDefinition } from "@sovereign/toolkit";
import type { TaskRegistry } from "./task-registry.js";

export function createTaskParticipantTools(registry: TaskRegistry, workspaceId: string): readonly RuntimeToolDefinition[] {
  const store = registry.participantStore(), workspace = () => workspaceId;
  const text = { type: "string", minLength: 1, maxLength: 128 } as const;
  const id = z.string().min(1).max(128), assignment = z.string().max(2000);
  const write = { version: "1.0.0", category: "tasks", requiredCapabilities: ["tasks.write"], sideEffect: "write",
    destructive: false, permissionLevel: "workspace", approvalMode: "none" } as const;
  return [
    defineTool({ ...write, name: "tasks.participants.request", title: "Request a named contributor seat",
      description: "Request contributor access to an existing Task without claiming it or creating another Task. The server binds your authenticated principal and exact transport session. This returns only your request; it grants no Task read/write or workspace access until the current owner approves it. A new transport requires a new request and approval.",
      inputSchema: objectSchema({ taskId: text, agentId: text, agentName: { type: "string", minLength: 1, maxLength: 160 },
        assignment: { type: "string", maxLength: 2000 } }, ["taskId", "agentId", "agentName"]) },
      { taskId: id, agentId: id, agentName: z.string().min(1).max(160), assignment: assignment.optional() },
      ({ principal, sessionId }, input) => store.request(input as TaskParticipantRequestInput, { principalId: principal.id, sessionId }), workspace),
    defineTool({ ...write, name: "tasks.participants.manage", title: "Authorize or assign a Task contributor",
      description: "The current owner in its live session may approve one exact request, change its assignment or revoke it. Read participants.list first and supply ownerEpoch and participant revision for compare-and-swap protection. Approval is bound to that request's authenticated principal/session and current ownership epoch. It grants signed assistant replies and exact Task reads only; Task ownership, overall progress, global inbox ACK and filesystem permissions are unchanged.",
      inputSchema: objectSchema({ taskId: text, agentId: text, participantId: text,
        expectedOwnerEpoch: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
        expectedRevision: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
        action: { type: "string", enum: ["approve", "assign", "revoke"] }, assignment: { type: "string", maxLength: 2000 } },
      ["taskId", "agentId", "participantId", "expectedOwnerEpoch", "expectedRevision", "action"]) },
      { taskId: id, agentId: id, participantId: id, expectedOwnerEpoch: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        expectedRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER), action: z.enum(["approve", "assign", "revoke"]), assignment: assignment.optional() },
      ({ principal, sessionId }, input) => store.manage(input as TaskParticipantManageInput, { principalId: principal.id, sessionId }), workspace),
    defineTool({ ...write, name: "tasks.participants.check_in", title: "Update your contributor assignment",
      description: "Update only your own assignment status and personal read receipt on this exact authenticated session. acknowledgeThroughSequence refers only to this Task's own sequence space, not merged-source sequences. It never acknowledges the owner inbox or coordination mailbox and cannot change the overall Task status/progress.",
      inputSchema: objectSchema({ taskId: text, agentId: text, workStatus: { type: "string", enum: ["assigned", "working", "blocked", "done"] },
        acknowledgeThroughSequence: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER } }, ["taskId", "agentId"]) },
      { taskId: id, agentId: id, workStatus: z.enum(["assigned", "working", "blocked", "done"]).optional(),
        acknowledgeThroughSequence: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional() },
      ({ principal, sessionId }, input) => store.checkIn(input as TaskParticipantCheckInInput, { principalId: principal.id, sessionId }), workspace),
    defineTool({ version: "1.0.0", category: "tasks", requiredCapabilities: ["tasks.read"], sideEffect: "read", destructive: false,
      permissionLevel: "observe", approvalMode: "none", name: "tasks.participants.list", title: "Read Task contributor assignments",
      description: "Read this Task's named contributors, assignments and their own read receipts. The owner principal can also inspect pending requests and the authenticated identities for approval. A contributor reads only within its exact current grant. Revocation, closed/expired session or ownership changes remove access.",
      inputSchema: objectSchema({ taskId: text, offset: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
        limit: { type: "integer", minimum: 1, maximum: 100 } }, ["taskId"]) },
      { taskId: id, offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(), limit: z.number().int().min(1).max(100).optional() },
      ({ principal, sessionId }, input) => store.list(input.taskId, { principalId: principal.id, sessionId }, input.offset, input.limit), workspace),
  ];
}
