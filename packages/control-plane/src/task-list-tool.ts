import { z } from "zod";
import { MIN_RESPONSE_BUDGET, MAX_RESPONSE_BUDGET } from "@sovereign/runtime-core";
import { defineTool, objectSchema, type RuntimeToolDefinition } from "@sovereign/toolkit";
import type { TaskListQuery } from "@sovereign/control-plane-contract";
import type { TaskRegistry } from "./task-registry.js";

export function createTaskListTool(registry: TaskRegistry, workspaceId: string): RuntimeToolDefinition {
  return defineTool({
    name: "tasks.list", version: "2.1.0", title: "Find and list tasks",
    description: "Search this principal's tasks across projects. Minimal results contain only task id/title/status/updatedAt and project id/name; request detail=summary or full for more. query defaults to whitespace-separated literal AND terms over title, summary and retained merged history. searchMode=related segments natural-language words and includes partial word matches, explicitly reporting matched and unmatched terms with real source evidence. Filter by projectId, status and inclusive updatedAfter/updatedBefore. archiveFilter defaults to unarchived; use all to search archived retained history too. Old offset/limit keeps activity order; cursor=start begins stable createdAt/id traversal and follow nextCursor with the same filters (or cursor alone). New tasks are excluded from that cursor traversal; later edits remain live. Pages contain whole records within an overall MCP UTF-8/estimated-token budget, not cut JSON. Use tasks.get or tasks.messages.list for selected task details.",
    category: "tasks", requiredCapabilities: ["tasks.read"], sideEffect: "read", destructive: false,
    permissionLevel: "observe", approvalMode: "none",
    inputSchema: objectSchema({
      offset: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      limit: { type: "integer", minimum: 1, maximum: 100 },
      archiveFilter: { type: "string", enum: ["unarchived", "archived", "all"] },
      query: { type: "string", maxLength: 256, description: "At most eight whitespace-separated literal AND terms." },
      searchMode: { type: "string", enum: ["literal", "related"], default: "literal" },
      projectId: { type: "string", minLength: 1, maxLength: 128 },
      status: { type: "string", enum: ["queued", "planning", "running", "waiting-user", "blocked", "succeeded", "failed", "cancelled"] },
      updatedAfter: { type: "string", minLength: 1, maxLength: 64 },
      updatedBefore: { type: "string", minLength: 1, maxLength: 64 },
      detail: { type: "string", enum: ["minimal", "summary", "full"] },
      cursor: { type: "string", minLength: 1, maxLength: 4096 },
      maxBytes: { type: "integer", minimum: MIN_RESPONSE_BUDGET.maxBytes, maximum: MAX_RESPONSE_BUDGET.maxBytes },
      maxEstimatedTokens: { type: "integer", minimum: MIN_RESPONSE_BUDGET.maxEstimatedTokens, maximum: MAX_RESPONSE_BUDGET.maxEstimatedTokens },
    }, []),
  }, {
    offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    archiveFilter: z.enum(["unarchived", "archived", "all"]).optional(),
    query: z.string().max(256).optional(),
    searchMode: z.enum(["literal", "related"]).optional(),
    projectId: z.string().min(1).max(128).optional(),
    status: z.enum(["queued", "planning", "running", "waiting-user", "blocked", "succeeded", "failed", "cancelled"]).optional(),
    updatedAfter: z.string().min(1).max(64).optional(),
    updatedBefore: z.string().min(1).max(64).optional(),
    detail: z.enum(["minimal", "summary", "full"]).optional(),
    cursor: z.string().min(1).max(4096).optional(),
    maxBytes: z.number().int().min(MIN_RESPONSE_BUDGET.maxBytes).max(MAX_RESPONSE_BUDGET.maxBytes).optional(),
    maxEstimatedTokens: z.number().int().min(MIN_RESPONSE_BUDGET.maxEstimatedTokens).max(MAX_RESPONSE_BUDGET.maxEstimatedTokens).optional(),
  }, ({ principal }, input) => registry.queryForPrincipal(principal.id, input as TaskListQuery), () => workspaceId);
}
