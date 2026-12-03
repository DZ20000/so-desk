import type { DesktopTaskDetail, DesktopTaskMessage, DesktopTaskStatus } from "../../../../shared.js";
import { taskBoardAgentPresence } from "../../../task-board-model.js";

export type TaskMessageDelivery = "saved" | "acknowledged" | "agent-message" | "system-message";
/** No delivered/read/replyTo field exists in the bridge DTO. */
export function taskMessageDelivery(message: DesktopTaskMessage): TaskMessageDelivery {
  if (message.role === "assistant") return "agent-message";
  if (message.role === "system") return "system-message";
  return message.acknowledgedAt === null ? "saved" : "acknowledged";
}
export interface TaskConversationFacts {
  readonly primaryStatus: DesktopTaskStatus;
  readonly agentPresence: ReturnType<typeof taskBoardAgentPresence>;
  readonly hasAssignedAgent: boolean;
  readonly latestUserMessage: DesktopTaskMessage | null;
  readonly latestAgentMessage: DesktopTaskMessage | null;
  readonly latestUserDelivery: "none" | "saved" | "acknowledged";
  /** Chronology only; this is not proof of a reply to that user message. */
  readonly agentMessageAfterLatestUser: DesktopTaskMessage | null;
}
export function taskConversationFacts(detail: DesktopTaskDetail): TaskConversationFacts {
  const latestUserMessage = detail.messages.findLast(message => message.role === "user") ?? null;
  const latestAgentMessage = detail.messages.findLast(message => message.role === "assistant") ?? null;
  return {
    primaryStatus: detail.task.status,
    agentPresence: taskBoardAgentPresence(detail.task),
    hasAssignedAgent: detail.task.source !== "inferred" && detail.task.agent.id !== null,
    latestUserMessage,
    latestAgentMessage,
    latestUserDelivery: latestUserMessage === null ? "none" : latestUserMessage.acknowledgedAt === null ? "saved" : "acknowledged",
    agentMessageAfterLatestUser: latestUserMessage !== null && latestAgentMessage !== null &&
      latestAgentMessage.sequence > latestUserMessage.sequence ? latestAgentMessage : null,
  };
}
