import { createTaskParticipantTools } from "./task-participant-tools.js";
import { createTaskAttachmentTools } from "./task-attachment-tools.js";

import type {
  GatewayRuntimeOptions,
  ToolExecutionActivityEvent,
} from "@sovereign/gateway/runtime";

import { createTaskCoordinationTools } from "./task-coordination-tools.js";
import type { TaskRegistry } from "./task-registry.js";
import { createTaskTools } from "./task-tools.js";
import { createTaskContextSummaryTools } from "./task-context-summary-tools.js";

import { isTaskActivityIgnoredTool } from "./task-activity-policy.js";
export { isTaskActivityIgnoredTool } from "./task-activity-policy.js";

function bestEffort(operation: () => void): void {
  try {
    operation();
  } catch {
    // Session lease bookkeeping is advisory and must not affect MCP traffic.
  }
}


export function touchTaskSessionForToolActivity(
  registry: TaskRegistry,
  event: ToolExecutionActivityEvent,
): void {
  if (event.sessionId === null) return;
  bestEffort(() => {
    registry.touchSessionActivity(
      event.principalId,
      event.sessionId,
      event.phase === "started"
        ? event.startedAt
        : (event.completedAt ?? event.startedAt),
    );
    if (!isTaskActivityIgnoredTool(event.toolName)) registry.contextSummaries.observe(event);
  });
}

export function createTaskGatewaySessionCallbacks(
  registry: TaskRegistry,
): Pick<
  GatewayRuntimeOptions,
  "onExternalSessionActivity" | "onExternalSessionClosed" | "onTaskCoordinationInbox" | "onTaskOperatorInbox" | "taskParticipantBinding"
> {
  const participants = registry.participantStore();
  return {
    taskParticipantBinding: {
      prepare: participants.prepareBindingIntent.bind(participants),
      inspect: participants.inspectBindingIntent.bind(participants),
    },
    onTaskOperatorInbox: (request) => registry.inboxForSession(
      request.principalId, request.sessionId, request.workspaceRoot, request.messageLimit, request.fits,
    ),
    onTaskCoordinationInbox: (request) => registry.coordinationStore().piggybackForSession({
      principalId: request.principalId,
      sessionId: request.sessionId,
      workspaceRoot: request.workspaceRoot,
    }, { limit: request.limit, maxBytes: request.maxBytes, ...(request.fits === undefined ? {} : { fits: request.fits }) }),
    onExternalSessionActivity: (event) => {
      bestEffort(() => {
        registry.touchSessionActivity(
          event.principalId,
          event.sessionId,
          event.observedAt,
        );
      });
    },
    onExternalSessionClosed: (event) => {
      bestEffort(() => {
        registry.closeSession(
          event.principalId,
          event.sessionId,
          event.reason,
          event.observedAt,
        );
      });
    },
  };
}

export function createTaskGatewayToolDefinitions(
  registry: TaskRegistry,
  projectRoot: string,
  workspaceId: string,
) {
  return [
    ...createTaskContextSummaryTools(registry, workspaceId),
    ...createTaskTools(registry, projectRoot, workspaceId),
    ...createTaskAttachmentTools(registry, workspaceId),
    ...createTaskParticipantTools(registry, workspaceId),
    ...createTaskCoordinationTools(
      registry.coordinationStore(),
      projectRoot,
      workspaceId,
    ),
  ];
}
