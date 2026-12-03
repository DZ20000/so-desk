import { z } from "zod";
import { defineTool, objectSchema } from "@sovereign/toolkit";
import type { TaskRegistry } from "./task-registry.js";

export function createTaskContextSummaryTools(registry: TaskRegistry, workspaceId: string) {
  const base = { version: "1.0.0", category: "tasks", destructive: false, approvalMode: "none" } as const;
  const text = { type: "string", minLength: 1, maxLength: 128 };
  return [
    defineTool({ ...base, name: "tasks.context.summary.pending", title: "Read current-session stage summary request",
      description: "Read a system stage-summary request for the current Task and authenticated session. It is not a new user message; continue the existing turn and report a concise factual stage summary at a natural work break. No request means no action.",
      requiredCapabilities: ["tasks.read"], permissionLevel: "observe", sideEffect: "read", inputSchema: objectSchema({}, []) }, {},
    ({principal, sessionId}) => ({ requests: registry.contextSummaries.pending(principal.id, sessionId ?? null) })),
    defineTool({ ...base, name: "tasks.context.summary.submit", title: "Save a stage summary",
      description: "Save a factual work/decisions/unfinished-items summary for a pending request from this same session and Task owner. Never include hidden reasoning. The original message range and observed activity times are fixed by SO; this does not send a chat message, change user delivery, or start another model turn.",
      requiredCapabilities: ["tasks.write"], permissionLevel: "workspace", sideEffect: "write",
      inputSchema: objectSchema({taskId:text, requestId:text, agentId:text, content:{type:"string",minLength:1,maxLength:8000}}, ["taskId","requestId","agentId","content"]) },
    { taskId:z.string().min(1).max(128), requestId:z.string().min(1).max(128), agentId:z.string().min(1).max(128), content:z.string().min(1).max(8000) },
    ({principal, sessionId}, input) => registry.contextSummaries.submit(input.taskId,input.requestId,input.agentId,principal.id,sessionId ?? null,input.content), () => workspaceId),
  ];
}
