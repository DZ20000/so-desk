import { createTaskReadTools } from "./task-read-tools.js";
import { createTaskListTool } from "./task-list-tool.js";
import { taskRelatedConversationProperty, taskRelatedConversationSchema } from "./task-related-conversations.js";
import { z } from "zod";
import { RuntimeError } from "@sovereign/runtime-core";
import { taskReplyInputSchema } from "./task-reply.js";

import type {
  DesktopTaskCategory,
  DesktopTaskClaimInput,
  DesktopTaskCreateInput,
  DesktopTaskHeartbeatInput,
  DesktopTaskInboxInput,
  DesktopTaskMessageInput,
  DesktopTaskMessageListInput,
  DesktopTaskStatus,
  DesktopTaskStep,
  DesktopTaskUnassignInput,
  DesktopTaskUpdateInput,
} from "@sovereign/control-plane-contract";
import {
  defineTool,
  objectSchema,
  type RuntimeToolDefinition,
} from "@sovereign/toolkit";

import { TaskRegistry } from "./task-registry.js";

const taskCategory = z.enum([
  "development",
  "testing",
  "build",
  "research",
  "maintenance",
  "automation",
  "other",
]);
const taskStatus = z.enum([
  "queued",
  "planning",
  "running",
  "waiting-user",
  "blocked",
  "succeeded",
  "failed",
  "cancelled",
]);
const heartbeatStatus = z.enum([
  "planning",
  "running",
  "waiting-user",
  "blocked",
]);
const taskStepStatus = z.enum([
  "pending",
  "running",
  "succeeded",
  "failed",
  "skipped",
]);
const taskStep = z
  .object({
    id: z.string().min(1).max(128),
    title: z.string().min(1).max(240),
    status: taskStepStatus,
    updatedAt: z
      .string()
      .min(1)
      .max(64)
      .refine(
        (value) => Number.isFinite(Date.parse(value)),
        "Step update timestamp must be an ISO date-time.",
      ),
  })
  .strict();
const nullableProgress = z
  .number()
  .int()
  .min(0)
  .max(1_000_000)
  .nullable()
  .optional();

function taskProperties(): Readonly<
  Record<string, Readonly<Record<string, unknown>>>
> {
  return {
    projectRoot: { type: "string", minLength: 1, maxLength: 4_096, description: "Logical project directory for grouping this Task; this does not authorize filesystem or process access." },
    projectName: { type: "string", minLength: 1, maxLength: 160 },
    title: { type: "string", minLength: 1, maxLength: 200 },
    category: {
      type: "string",
      enum: [
        "development",
        "testing",
        "build",
        "research",
        "maintenance",
        "automation",
        "other",
      ],
    },
    summary: { type: "string", maxLength: 2_000 },
    status: {
      type: "string",
      enum: [
        "queued",
        "planning",
        "running",
        "waiting-user",
        "blocked",
        "succeeded",
        "failed",
        "cancelled",
      ],
    },
    currentStep: { type: "string", maxLength: 400 },
    progressCurrent: {
      type: ["integer", "null"],
      minimum: 0,
      maximum: 1_000_000,
    },
    progressTotal: {
      type: ["integer", "null"],
      minimum: 0,
      maximum: 1_000_000,
    },
    progressLabel: { type: ["string", "null"], maxLength: 240 },
    steps: {
      type: "array",
      maxItems: 100,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          id: { type: "string", minLength: 1, maxLength: 128 },
          title: { type: "string", minLength: 1, maxLength: 240 },
          status: {
            type: "string",
            enum: ["pending", "running", "succeeded", "failed", "skipped"],
          },
          updatedAt: {
            type: "string",
            minLength: 1,
            maxLength: 64,
            format: "date-time",
          },
        },
        required: ["id", "title", "status", "updatedAt"],
      },
    },
    agentId: { type: "string", minLength: 1, maxLength: 128 },
    agentName: { type: "string", minLength: 1, maxLength: 160 },
    idempotencyKey: { type: "string", minLength: 1, maxLength: 256 },
    relatedConversation: taskRelatedConversationProperty,
  };
}

export function createTaskTools(
  registry: TaskRegistry,
  defaultProjectRoot: string,
  defaultWorkspaceId: string,
): readonly RuntimeToolDefinition[] {
  const workspace = (): string => defaultWorkspaceId;
  // Task metadata follows its authenticated owner. Execution directory grants are separate.
  return [
    createTaskListTool(registry, defaultWorkspaceId),
    defineTool(
      {
        name: "tasks.inbox",
        version: "1.0.0",
        title: "Read operator message inbox",
        description:
          "Read pending operator messages from the local Tasks panel across every task owned by this Agent principal. Call this before starting work, after long-running operations, and before a final response. Process messages in sequence order, then acknowledge each task through tasks.heartbeat.",
        category: "tasks",
        requiredCapabilities: ["tasks.read"],
        sideEffect: "read",
        destructive: false,
        permissionLevel: "observe",
        approvalMode: "none",
        inputSchema: objectSchema(
          {
            taskLimit: { type: "integer", minimum: 1, maximum: 50 },
            messageLimit: { type: "integer", minimum: 1, maximum: 50 },
          },
          [],
        ),
      },
      {
        taskLimit: z.number().int().min(1).max(50).optional(),
        messageLimit: z.number().int().min(1).max(50).optional(),
      },
      ({ principal }, input) =>
        registry.inboxForPrincipal(
          principal.id,
          (input as DesktopTaskInboxInput).taskLimit,
          (input as DesktopTaskInboxInput).messageLimit,
        ),
      workspace,
    ),
    ...createTaskReadTools(registry, defaultWorkspaceId),
    defineTool(
      {
        name: "tasks.create",
        version: "1.0.0",
        title: "Create a task for one user goal",
        description:
          "Create one project task per user goal. Project grouping is independent of this connection's authorized execution workspace. Keep small steps, checks and retries in the existing Task. Reuse the same task ID and idempotency key after reconnecting; a matching archived task must be restored explicitly.",
        category: "tasks",
        requiredCapabilities: ["tasks.write"],
        sideEffect: "write",
        destructive: false,
        permissionLevel: "workspace",
        approvalMode: "none",
        inputSchema: objectSchema(taskProperties(), ["title"]),
      },
      {
        projectRoot: z.string().min(1).max(4_096).optional(),
        projectName: z.string().min(1).max(160).optional(),
        title: z.string().min(1).max(200),
        category: taskCategory.optional(),
        summary: z.string().max(2_000).optional(),
        status: taskStatus.optional(),
        currentStep: z.string().max(400).optional(),
        progressCurrent: nullableProgress,
        progressTotal: nullableProgress,
        progressLabel: z.string().max(240).nullable().optional(),
        steps: z.array(taskStep).max(100).optional(),
        agentId: z.string().min(1).max(128).optional(),
        agentName: z.string().min(1).max(160).optional(),
        idempotencyKey: z.string().min(1).max(256).optional(),
        relatedConversation: taskRelatedConversationSchema.optional(),
      },
      ({ principal, sessionId }, input) =>
        registry.createTask(
          input as DesktopTaskCreateInput,
          principal.id,
          defaultProjectRoot,
          "agent",
          sessionId,
        ),
      workspace,
    ),
    defineTool(
      {
        name: "tasks.claim",
        version: "1.0.0",
        title: "Explicitly claim an inactive Task",
        description:
          "Explicitly claim an unassigned, stale or offline non-terminal Task with compare-and-swap protection. An online Agent cannot be replaced. Use expectedCurrentAgentId to prevent racing another recovery session.",
        category: "tasks",
        requiredCapabilities: ["tasks.write"],
        sideEffect: "write",
        destructive: false,
        permissionLevel: "workspace",
        approvalMode: "none",
        inputSchema: objectSchema(
          {
            taskId: { type: "string", minLength: 1, maxLength: 128 },
            agentId: { type: "string", minLength: 1, maxLength: 128 },
            agentName: { type: "string", minLength: 1, maxLength: 160 },
            expectedCurrentAgentId: {
              type: ["string", "null"],
              minLength: 1,
              maxLength: 128,
            },
            relatedConversation: taskRelatedConversationProperty,
          },
          ["taskId", "agentId", "agentName"],
        ),
      },
      {
        taskId: z.string().min(1).max(128),
        agentId: z.string().min(1).max(128),
        agentName: z.string().min(1).max(160),
        expectedCurrentAgentId: z
          .string()
          .min(1)
          .max(128)
          .nullable()
          .optional(),
        relatedConversation: taskRelatedConversationSchema.optional(),
      },
      ({ principal, sessionId }, input) => {
        registry.taskForPrincipal(input.taskId, principal.id);
        return registry.claimTask(
          input as DesktopTaskClaimInput,
          principal.id,
          sessionId,
        );
      },
      workspace,
    ),
    defineTool(
      {
        name: "tasks.update",
        version: "1.0.0",
        title: "Update task",
        description:
          "Update a Task owned by the current Agent. agentId is required and must match the current owner. This tool cannot transfer or unassign ownership.",
        category: "tasks",
        requiredCapabilities: ["tasks.write"],
        sideEffect: "write",
        destructive: false,
        permissionLevel: "workspace",
        approvalMode: "none",
        inputSchema: objectSchema(
          {
            taskId: { type: "string", minLength: 1, maxLength: 128 },
            title: { type: "string", minLength: 1, maxLength: 200 },
            category: {
              type: "string",
              enum: [
                "development",
                "testing",
                "build",
                "research",
                "maintenance",
                "automation",
                "other",
              ],
            },
            status: {
              type: "string",
              enum: [
                "queued",
                "planning",
                "running",
                "waiting-user",
                "blocked",
                "succeeded",
                "failed",
                "cancelled",
              ],
            },
            summary: { type: "string", maxLength: 2_000 },
            currentStep: { type: "string", maxLength: 400 },
            progressCurrent: {
              type: ["integer", "null"],
              minimum: 0,
              maximum: 1_000_000,
            },
            progressTotal: {
              type: ["integer", "null"],
              minimum: 0,
              maximum: 1_000_000,
            },
            progressLabel: { type: ["string", "null"], maxLength: 240 },
            steps: taskProperties().steps!,
            agentId: { type: "string", minLength: 1, maxLength: 128 },
            agentName: {
              type: "string",
              minLength: 1,
              maxLength: 160,
            },
          },
          ["taskId", "agentId"],
        ),
      },
      {
        taskId: z.string().min(1).max(128),
        title: z.string().min(1).max(200).optional(),
        category: taskCategory.optional(),
        status: taskStatus.optional(),
        summary: z.string().max(2_000).optional(),
        currentStep: z.string().max(400).optional(),
        progressCurrent: nullableProgress,
        progressTotal: nullableProgress,
        progressLabel: z.string().max(240).nullable().optional(),
        steps: z.array(taskStep).max(100).optional(),
        agentId: z.string().min(1).max(128),
        agentName: z.string().min(1).max(160).optional(),
      },
      ({ principal, sessionId }, input) => {
        registry.taskForPrincipal(input.taskId, principal.id);
        return registry.updateTask(
          input as DesktopTaskUpdateInput,
          principal.id,
          sessionId,
        );
      },
      workspace,
    ),
    defineTool(
      {
        name: "tasks.unassign",
        version: "1.0.0",
        title: "Explicitly unassign a Task",
        description:
          "Explicitly remove the current Agent owner from a non-terminal formal Task. agentId must match the current owner; later ownership requires tasks.claim.",
        category: "tasks",
        requiredCapabilities: ["tasks.write"],
        sideEffect: "write",
        destructive: false,
        permissionLevel: "workspace",
        approvalMode: "none",
        inputSchema: objectSchema(
          {
            taskId: { type: "string", minLength: 1, maxLength: 128 },
            agentId: { type: "string", minLength: 1, maxLength: 128 },
            agentName: { type: "string", minLength: 1, maxLength: 160 },
          },
          ["taskId", "agentId"],
        ),
      },
      {
        taskId: z.string().min(1).max(128),
        agentId: z.string().min(1).max(128),
        agentName: z.string().min(1).max(160).optional(),
      },
      ({ principal, sessionId }, input) => {
        registry.taskForPrincipal(input.taskId, principal.id);
        return registry.unassignTask(
          input as DesktopTaskUnassignInput,
          principal.id,
          sessionId,
        );
      },
      workspace,
    ),
    defineTool(
      {
        name: "tasks.heartbeat",
        version: "1.0.0",
        title: "Update Agent heartbeat",
        description:
          "Refresh Agent presence and task progress. The byte-bounded response includes the next user messages not yet acknowledged by the Agent; acknowledge the last delivered sequence and repeat until none remain.",
        category: "tasks",
        requiredCapabilities: ["tasks.write"],
        sideEffect: "write",
        destructive: false,
        permissionLevel: "workspace",
        approvalMode: "none",
        inputSchema: objectSchema(
          {
            taskId: { type: "string", minLength: 1, maxLength: 128 },
            agentId: { type: "string", minLength: 1, maxLength: 128 },
            agentName: { type: "string", minLength: 1, maxLength: 160 },
            status: {
              type: "string",
              enum: ["planning", "running", "waiting-user", "blocked"],
            },
            currentStep: { type: "string", maxLength: 400 },
            progressCurrent: {
              type: ["integer", "null"],
              minimum: 0,
              maximum: 1_000_000,
            },
            progressTotal: {
              type: ["integer", "null"],
              minimum: 0,
              maximum: 1_000_000,
            },
            progressLabel: { type: ["string", "null"], maxLength: 240 },
            acknowledgeThroughSequence: {
              type: "integer",
              minimum: 0,
              maximum: Number.MAX_SAFE_INTEGER,
            },
            relatedConversation: taskRelatedConversationProperty,
          },
          ["taskId", "agentId"],
        ),
      },
      {
        taskId: z.string().min(1).max(128),
        agentId: z.string().min(1).max(128),
        agentName: z.string().min(1).max(160).optional(),
        status: heartbeatStatus.optional(),
        currentStep: z.string().max(400).optional(),
        progressCurrent: nullableProgress,
        progressTotal: nullableProgress,
        progressLabel: z.string().max(240).nullable().optional(),
        acknowledgeThroughSequence: z
          .number()
          .int()
          .min(0)
          .max(Number.MAX_SAFE_INTEGER)
          .optional(),
        relatedConversation: taskRelatedConversationSchema.optional(),
      },
      ({ principal, sessionId }, input) => {
        registry.taskForPrincipal(input.taskId, principal.id);
        return registry.heartbeat(
          input as DesktopTaskHeartbeatInput,
          principal.id,
          sessionId,
        );
      },
      workspace,
    ),
    defineTool(
      {
        name: "tasks.messages.list",
        version: "2.1.0",
        title: "Read task messages",
        description:
          "Read a byte-bounded history page for this principal. By default includes complete merged history; continue with nextCursor, or use cursor=start. Explicit afterSequence reads only this Task and cannot be combined with cursor. Optional authorAgentId selects one exact stored author; latest=true reads their newest limit messages (or everyone’s latest when author is omitted), in chronological order, with nextCursor continuing to earlier history. Keep the same selection when following the cursor. Selection cannot combine with afterSequence, never grants Task access and never acknowledges messages. The response echoes selection; history counts cover the full authorized source set.",
        category: "tasks",
        requiredCapabilities: ["tasks.read"],
        sideEffect: "read",
        destructive: false,
        permissionLevel: "observe",
        approvalMode: "none",
        inputSchema: objectSchema(
          {
            taskId: { type: "string", minLength: 1, maxLength: 128 },
            authorAgentId: { type: "string", minLength: 1, maxLength: 128 },
            latest: { type: "boolean", default: false },
            cursor: { type: "string", minLength: 1, maxLength: 2_048 },
            afterSequence: {
              type: "integer",
              minimum: 0,
              maximum: Number.MAX_SAFE_INTEGER,
            },
            limit: { type: "integer", minimum: 1, maximum: 500 },
          },
          ["taskId"],
        ),
      },
      {
        taskId: z.string().min(1).max(128),
        authorAgentId: z.string().min(1).max(128).optional(),
        latest: z.boolean().optional(),
        cursor: z.string().min(1).max(2_048).optional(),
        afterSequence: z
          .number()
          .int()
          .min(0)
          .max(Number.MAX_SAFE_INTEGER)
          .optional(),
        limit: z.number().int().min(1).max(500).optional(),
      },
      ({ principal, sessionId }, input) => {
        registry.taskForReader(input.taskId, principal.id, sessionId);
        return registry.readMessagePage(input as DesktopTaskMessageListInput);
      },
      workspace,
    ),
    defineTool(
      {
        name: "tasks.message.send",
        version: "1.0.0",
        title: "Send task message",
        description:
          "Send an assistant message into this Task's operator-visible conversation. Put deliverables in the established project directory under existing project rules. Lead with the observable outcome, actual verification and any action needed from the user. Keep technical paths, digests, tool envelopes, session/run/frame/receipt IDs, command output and long logs in existing Task technical records, attachments or a technical-details tab; show them only when explicitly requested, except an actionable location genuinely needed when no established output location is known. Do not repeat known project paths. agentId must match the current Task owner or this session’s explicitly approved contributor identity. Contributor messages preserve the owner and its global ACK. This is not an inter-Task channel; use tasks.coordination.send for Agent-to-Agent coordination. Optional blocks let you compose and reorder Markdown, tabs, image previews and choice questions. Keep content as a readable plain-text fallback. Image blocks accept existing attachmentId values, or a workspace-relative path for a generated PNG/JPEG/WebP inside the authorized execution workspace. Paths require files.read and are converted to authorized attachment IDs before saving. Choices send one user answer into this same Task; do not include executable HTML or remote image URLs.",
        category: "tasks",
        requiredCapabilities: ["tasks.write"],
        sideEffect: "write",
        destructive: false,
        permissionLevel: "workspace",
        approvalMode: "none",
        inputSchema: objectSchema(
          {
            taskId: { type: "string", minLength: 1, maxLength: 128 },
            content: { type: "string", minLength: 1, maxLength: 8_000 },
            agentId: { type: "string", minLength: 1, maxLength: 128 },
            agentName: { type: "string", minLength: 1, maxLength: 160 },
            blocks: z.toJSONSchema(taskReplyInputSchema, { unrepresentable: "any" }),
          },
          ["taskId", "content", "agentId"],
        ),
      },
      {
        taskId: z.string().min(1).max(128),
        content: z.string().min(1).max(8_000),
        blocks: taskReplyInputSchema.optional(),
        agentId: z.string().min(1).max(128),
        agentName: z.string().min(1).max(160).optional(),
      },
      ({ principal, sessionId }, input) => {
        if (input.content.startsWith("SOVEREIGN_TASK_CONTEXT_SUMMARY") && input.blocks !== undefined) throw new RuntimeError("INVALID_INPUT", "Stage summary compatibility submission does not accept reply blocks.", 400);
        if (input.blocks) {
          if (input.blocks.some(b => b.type === "image" && "path" in b || b.type === "tabs" && b.tabs.some(t => t.blocks.some(l => l.type === "image" && "path" in l))) && !principal.capabilities.has("files.read")) {
            throw new RuntimeError("POLICY_DENIED", "Publishing workspace image output requires files.read.", 403);
          }
          return registry.addAgentReply(input.taskId, input.content, input.agentId, input.agentName, principal.id, sessionId, defaultProjectRoot, input.blocks);
        }
        return registry.addAgentMessage(
          input.taskId,
          input.content,
          "assistant",
          input.agentId,
          input.agentName,
          principal.id,
          sessionId,
        );
      },
      workspace,
    ),
  ];
}

export const TASK_TOOL_CATEGORIES: readonly DesktopTaskCategory[] = [
  "development",
  "testing",
  "build",
  "research",
  "maintenance",
  "automation",
  "other",
];
export const TASK_TOOL_STATUSES: readonly DesktopTaskStatus[] = [
  "queued",
  "planning",
  "running",
  "waiting-user",
  "blocked",
  "succeeded",
  "failed",
  "cancelled",
];
export type TaskToolMessageInput = DesktopTaskMessageInput;
export type TaskToolStep = DesktopTaskStep;
