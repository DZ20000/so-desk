import { projectTaskExecution } from "../../../shared.js";
import type { DesktopRuntimeState, DesktopTaskDetail, DesktopTaskMessage } from "../../../shared.js";
import { taskBoardAgentPresence, taskBoardState } from "../../task-board-model.js";
import { taskConversationFacts } from "./domain/index.js";
import { activityTime, progressOf, type ProgressView } from "./model.js";

/** How long an unacknowledged message may wait quietly before the line turns amber. */
export const QUIET_WAIT_MS = 120_000;

export type StatusLineKind =
  | "runtime-down" | "not-acknowledged" | "pending" | "waiting-user" | "blocked" | "failed" | "completed" | "cancelled"
  | "live" | "stale" | "offline" | "unassigned" | "unconfirmed" | "resumable" | "paused" | "work-unconfirmed";

export interface StatusLineModel {
  readonly kind: StatusLineKind;
  readonly recordedStatus: DesktopTaskDetail["task"]["status"];
  readonly tone: "neutral" | "ok" | "warning" | "error";
  /** Unacknowledged user messages for the whole task (server counter, not just the loaded window). */
  readonly pendingCount: number;
  /** The oldest unacknowledged message in loaded messages, including retained history, for waiting time and “show”. */
  readonly oldestPending: DesktopTaskMessage | null;
  readonly presence: ReturnType<typeof taskBoardAgentPresence>;
  readonly hasAgent: boolean;
  readonly seen: { readonly kind: "activity" | "heartbeat"; readonly at: string } | null;
  readonly heartbeatAt: string | null;
  readonly progress: ProgressView | null;
  readonly step: string | null;
  readonly completedAt: string | null;
}

/**
 * The single line above the composer. The first matching rule wins (design §4.3, corrected):
 * an unacknowledged operator message outranks the stored waiting-user status, the stored status is
 * never changed, and nothing claims delivery, reading or typing.
 */
export function statusLineModel(detail: DesktopTaskDetail, runtime: DesktopRuntimeState | null, now: number, loadedMessages: readonly DesktopTaskMessage[] = detail.messages): StatusLineModel {
  const task = detail.task;
  const facts = taskConversationFacts(detail);
  const pendingMessages = loadedMessages.filter((message) => message.role === "user" && message.acknowledgedAt === null);
  const oldestPending = pendingMessages[0] ?? null;
  const pendingCount = Math.max(task.unreadUserMessageCount, pendingMessages.length);
  const presence = facts.agentPresence;
  const seen = activityTime(task);
  const base = {
    recordedStatus: task.status, pendingCount, oldestPending, presence, hasAgent: facts.hasAssignedAgent, seen,
    heartbeatAt: task.agent.lastHeartbeatAt, progress: progressOf(task.progress),
    step: task.currentStep.trim().length > 0 ? task.currentStep.trim() : null, completedAt: task.completedAt,
  };
  const make = (kind: StatusLineKind, tone: StatusLineModel["tone"]): StatusLineModel => ({ kind, tone, ...base });

  if (runtime !== null && runtime.phase !== "running") return make("runtime-down", runtime.phase === "error" ? "error" : "warning");
  if (pendingCount > 0) {
    const waitedFrom = oldestPending === null ? Number.NaN : Date.parse(oldestPending.createdAt);
    const activityAt = seen === null ? Number.NaN : Date.parse(seen.at);
    const quietSince = !Number.isFinite(activityAt) || activityAt <= waitedFrom;
    if (Number.isFinite(waitedFrom) && now - waitedFrom >= QUIET_WAIT_MS && (quietSince || presence !== "online")) return make("not-acknowledged", "warning");
    return make("pending", "neutral");
  }
  const state = taskBoardState(task, now);
  if (state === "waiting-user") return make("waiting-user", "warning");
  if (state === "blocked") return make("blocked", "warning");
  if (state === "failed") return make("failed", "error");
  if (task.status === "succeeded") return make("completed", "neutral");
  if (task.status === "cancelled") return make("cancelled", "neutral");
  if (!facts.hasAssignedAgent) return make("unassigned", "neutral");
  const execution = projectTaskExecution(task.execution, now);
  if (execution?.state === "running") return make("live", "ok");
  if (execution?.state === "paused") return make("paused", "neutral");
  if (execution?.state === "offline" && presence !== "offline") return make("work-unconfirmed", "neutral");
  if (presence === "online") return make("resumable", "neutral");
  if (presence === "stale") return make("stale", "warning");
  if (presence === "offline") return make("offline", "neutral");
  return make("unconfirmed", "neutral");
}

/** The composer hint follows the same facts; it never promises delivery. */
export function composerPlaceholderKey(model: StatusLineModel | null): "online" | "offline" | "reply" | "unassigned" {
  if (model === null) return "online";
  if (!model.hasAgent) return "unassigned";
  if (model.kind === "waiting-user") return "reply";
  if (model.presence === "offline" || model.presence === "unknown") return "offline";
  return "online";
}
