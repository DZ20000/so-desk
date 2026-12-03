import { z } from "zod";
import { defineTool, objectSchema, type RuntimeToolDefinition } from "@sovereign/toolkit";
import type { TaskRegistry } from "./task-registry.js";

export function createTaskAttachmentTools(registry: TaskRegistry, workspaceId: string): readonly RuntimeToolDefinition[] {
  const id = { type: "string", minLength: 1, maxLength: 128 } as const;
  return [
    defineTool({
      name: "tasks.attachments.read", version: "1.0.0", title: "Read a shared task file",
      description: "Read a bounded UTF-8 range from a local file explicitly shared in a task. Use the granted root taskId and attachmentId from the message; provide sourceTaskId only for its current explicitly merged source, not its display path. The grant covers that single file only. Moved, deleted or changed files are rejected. Follow nextOffsetBytes for more.",
      category: "tasks", requiredCapabilities: ["tasks.read", "files.read"], sideEffect: "read",
      destructive: false, permissionLevel: "workspace", approvalMode: "single-use",
      inputSchema: objectSchema({ taskId: id, attachmentId: id, sourceTaskId: id,
        offsetBytes: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
        maxBytes: { type: "integer", minimum: 4, maximum: 262_144 } }, ["taskId", "attachmentId"]),
    }, {
      taskId: z.string().min(1).max(128), attachmentId: z.string().uuid(), sourceTaskId: z.string().min(1).max(128).optional(),
      offsetBytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      maxBytes: z.number().int().min(4).max(262_144).optional(),
    }, ({ principal, sessionId }, input) => {
      return registry.readSharedTaskAttachment(input.taskId, input.attachmentId, principal.id, sessionId, input.sourceTaskId, "text", input.offsetBytes, input.maxBytes);
    }, () => workspaceId),
    defineTool({
      name: "tasks.attachments.read_image", version: "1.0.0", title: "Read a shared task image",
      description: "Read PNG, JPEG or WebP from a local file explicitly shared in a task as native MCP image content. Use the opaque attachmentId from the saved message. Maximum 6 MiB. The reference grants no parent-directory access; every read rechecks the exact owner/contributor grant, optional current merged source, and file identity.",
      category: "tasks", requiredCapabilities: ["tasks.read", "files.read"], sideEffect: "read",
      destructive: false, permissionLevel: "workspace", approvalMode: "single-use",
      inputSchema: objectSchema({ taskId: id, attachmentId: id, sourceTaskId: id }, ["taskId", "attachmentId"]),
    }, { taskId: z.string().min(1).max(128), attachmentId: z.string().uuid(), sourceTaskId: z.string().min(1).max(128).optional() }, ({ principal, sessionId }, input) => {
      return registry.readSharedTaskAttachment(input.taskId, input.attachmentId, principal.id, sessionId, input.sourceTaskId, "image");
    }, () => workspaceId),
  ];
}
