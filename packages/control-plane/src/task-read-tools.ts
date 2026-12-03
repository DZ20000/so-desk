import { z } from "zod";
import { TASK_EVENT_CONDITIONS, type TaskEventsWaitInput } from "@sovereign/control-plane-contract";
import { defineTool, objectSchema, type RuntimeToolDefinition } from "@sovereign/toolkit";
import type { TaskRegistry } from "./task-registry.js";

export function createTaskReadTools(registry: TaskRegistry, workspaceId: string): readonly RuntimeToolDefinition[] {
  const workspace = (): string => workspaceId;
  return [
    defineTool(
      {
        name: "tasks.get",
        version: "1.1.0",
        title: "Read task detail",
        description:
          "Read one task owned by this principal or explicitly shared with this exact contributor session, independent of the current workspace, with progress, steps, Agent heartbeat state and a byte-bounded latest window across explicitly merged sources. Original Task/message IDs and sequences are retained. Pass the oldest message historyCursor as beforeCursor for earlier merged history, or use tasks.messages.list v2. Task counters and ACK sequences remain local; history counts describe read coverage.",
        category: "tasks",
        requiredCapabilities: ["tasks.read"],
        sideEffect: "read",
        destructive: false,
        permissionLevel: "observe",
        approvalMode: "none",
        inputSchema: objectSchema(
          {
            taskId: { type: "string", minLength: 1, maxLength: 128 },
            messageLimit: { type: "integer", minimum: 1, maximum: 500 },
            beforeCursor: { type: "string", minLength: 1, maxLength: 2048 },
          },
          ["taskId"],
        ),
      },
      {
        taskId: z.string().min(1).max(128),
        messageLimit: z.number().int().min(1).max(500).optional(),
        beforeCursor: z.string().min(1).max(2048).optional(),
      },
      ({ principal, sessionId }, input) =>
        registry.detailForPrincipal(
          input.taskId,
          principal.id,
          input.messageLimit ?? 200,
          input.beforeCursor,
          sessionId,
        ),
      workspace,
    ),
    defineTool({
      name: "tasks.events.wait", version: "1.0.0", title: "Wait for task changes",
      description: "Wait for selected changes to one principal-owned Task, independent of the current workspace. First call without afterCursor returns a bounded metadata snapshot and cursor immediately; repeat with that cursor to wait up to 60000 ms (default 25000). Defaults: user/Agent messages, status/owner, steps/progress. Pure heartbeat renewal does not wake the default conditions. Optional activity watches business activity; coordination watches incoming arrivals or pending-count changes. Resync requires refreshing existing task/messages/inbox reads. This does not bind, claim, acknowledge or send; message bodies stay in existing tools.",
      category: "tasks", requiredCapabilities: ["tasks.read"], sideEffect: "read", destructive: false,
      permissionLevel: "observe", approvalMode: "none",
      inputSchema: objectSchema({
        taskId: { type: "string", minLength: 1, maxLength: 128 },
        afterCursor: { type: "string", minLength: 1, maxLength: 2048 },
        conditions: { type: "array", minItems: 1, maxItems: 5, uniqueItems: true,
          items: { type: "string", enum: [...TASK_EVENT_CONDITIONS] } },
        timeoutMs: { type: "integer", minimum: 0, maximum: 60000 },
      }, ["taskId"]),
    }, {
      taskId: z.string().min(1).max(128), afterCursor: z.string().min(1).max(2048).optional(),
      conditions: z.array(z.enum(TASK_EVENT_CONDITIONS)).min(1).max(5).optional(),
      timeoutMs: z.number().int().min(0).max(60000).optional(),
    }, ({ principal, signal }, input) => registry.waitForEvents(input as TaskEventsWaitInput, principal.id, signal), workspace),
  ];
}
