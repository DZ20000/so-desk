import { projectTaskExecution } from "../shared.js";
import type { DesktopTaskListItem, DesktopTaskStatus } from "../shared.js";

export type TaskBoardLane =
  "current" | "attention" | "unfinished" | "history" | "activity" | "all";

export type TaskBoardState =
  | DesktopTaskStatus
  | "follow-up-pending"
  | "observed-activity"
  | "activity-ended"
  | "resumable"
  | "execution-paused"
  | "execution-unconfirmed";

type TaskBoardItem = Pick<
  DesktopTaskListItem,
  | "id"
  | "title"
  | "status"
  | "source"
  | "agent"
  | "execution"
  | "lastActivityAt"
  | "updatedAt"
  | "unreadUserMessageCount"
  | "coordinationPendingCount"
>;

const ACTIVE_STATUSES = new Set<DesktopTaskStatus>([
  "queued",
  "planning",
  "running",
]);
const HISTORY_STATUSES = new Set<DesktopTaskStatus>(["succeeded", "cancelled"]);

const STATE_LABELS: Readonly<Record<TaskBoardState, string>> = {
  queued: "Queued",
  planning: "Planning",
  running: "Running",
  "waiting-user": "Waiting for you",
  blocked: "Blocked",
  succeeded: "Succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
  "follow-up-pending": "Follow-up pending",
  "observed-activity": "Observed activity",
  "activity-ended": "Activity ended",
  resumable: "Conversation available",
  "execution-paused": "Paused",
  "execution-unconfirmed": "Work not confirmed",
};

export type TaskActivityKind = Exclude<TaskBoardLane, "all">;

type TaskRecency = Pick<TaskBoardItem, "lastActivityAt" | "updatedAt">;

/** Business activity is authoritative; legacy hosts can still advance updatedAt for a heartbeat. */
export function taskBusinessUpdatedAt(task: TaskRecency): string | null {
  for (const value of [task.lastActivityAt, task.updatedAt]) {
    if (value !== null && Number.isFinite(Date.parse(value))) return value;
  }
  return null;
}

export interface TaskBoardCounts {
  readonly current: number;
  readonly attention: number;
  readonly unfinished: number;
  readonly history: number;
  readonly activity: number;
  readonly all: number;
}

function taskHasPendingTerminalFollowUp(task: TaskBoardItem): boolean {
  return (
    task.source !== "inferred" &&
    HISTORY_STATUSES.has(task.status) &&
    task.unreadUserMessageCount > 0
  );
}

function taskHasValidAgentHeartbeat(
  task: Pick<TaskBoardItem, "agent">,
): boolean {
  if (task.agent.lastHeartbeatAt === null) return false;
  return Number.isFinite(Date.parse(task.agent.lastHeartbeatAt));
}
export function taskBoardAgentPresence(task: Pick<TaskBoardItem, "agent">) {
  if (
    (task.agent.presence === "online" || task.agent.presence === "stale") &&
    !taskHasValidAgentHeartbeat(task)
  ) {
    return "unknown" as const;
  }
  return task.agent.presence;
}

export function taskHasCurrentAgentSession(task: TaskBoardItem): boolean {
  const presence = taskBoardAgentPresence(task);
  return (
    task.source !== "inferred" &&
    task.agent.id !== null &&
    (presence === "online" || presence === "stale") &&
    taskHasValidAgentHeartbeat(task)
  );
}

export function taskHasLiveAgent(task: TaskBoardItem, now = Date.now()): boolean {
  return ACTIVE_STATUSES.has(task.status) && projectTaskExecution(task.execution, now)?.state === "running";
}

export function taskNeedsOperatorAction(task: TaskBoardItem): boolean {
  if (task.source === "inferred") return false;
  // A saved operator message is awaiting the Agent, never another operator reply.
  if (task.status === "waiting-user") return task.unreadUserMessageCount === 0;
  return task.status === "blocked" || task.status === "failed";
}

export function taskBoardLane(
  task: TaskBoardItem,
  now = Date.now(),
): Exclude<TaskBoardLane, "all"> {
  if (task.source === "inferred") return "activity";
  if (HISTORY_STATUSES.has(task.status)) {
    return taskNeedsOperatorAction(task) ? "attention" : "history";
  }
  if (taskNeedsOperatorAction(task)) return "attention";
  if (ACTIVE_STATUSES.has(task.status) || (task.status === "waiting-user" && task.unreadUserMessageCount > 0)) {
    return taskHasLiveAgent(task, now) ? "current" : "unfinished";
  }
  return "history";
}

/** A view category only: elapsed time never completes, cancels or reassigns a task. */
export function taskActivityKind(task: TaskBoardItem, now = Date.now()): TaskActivityKind {
  return taskBoardLane(task, now);
}

export function taskBoardState(task: TaskBoardItem, now = Date.now()): TaskBoardState {
  if (task.source === "inferred") {
    return ACTIVE_STATUSES.has(task.status)
      ? "observed-activity"
      : "activity-ended";
  }
  if (taskHasPendingTerminalFollowUp(task)) return "follow-up-pending";
  if (ACTIVE_STATUSES.has(task.status)) {
    const execution = projectTaskExecution(task.execution, now);
    if (execution?.state === "running") return "running";
    if (execution?.state === "paused") return "execution-paused";
    if (execution?.state === "offline") return "execution-unconfirmed";
    return "resumable";
  }
  return task.status;
}

export function taskBoardStateLabel(task: TaskBoardItem): string {
  return STATE_LABELS[taskBoardState(task)];
}

export function taskBoardStateDetail(task: TaskBoardItem): string {
  const state = taskBoardState(task);
  if (state === "resumable") return "This conversation remains available. No current execution round has been confirmed.";
  if (state === "execution-paused") return "Execution is paused. Elapsed work time is retained.";
  if (state === "execution-unconfirmed") return "Execution is not currently confirmed. The timer is frozen and history is retained.";
  if (state === "waiting-user") return task.unreadUserMessageCount > 0
    ? "Your saved message is waiting for Agent acknowledgement."
    : "The Agent is waiting for your reply.";
  if (state === "follow-up-pending") {
    return "A user message is waiting for acknowledgement. The recorded task status has not changed.";
  }
  if (state === "blocked") {
    return "This work is blocked and needs review before it can continue.";
  }
  if (state === "failed") {
    return "This work failed and stays in Needs action until it is reviewed.";
  }
  if (state === "observed-activity") {
    return "Automatic activity is separate from tasks until an Agent claims it.";
  }
  if (state === "activity-ended") {
    return "Automatic activity ended and is retained separately for audit.";
  }
  if (state === "succeeded") return "Completed work is retained in History.";
  if (state === "cancelled") return "Cancelled work is retained in History.";
  if (task.agent.id === null) return "No Agent is assigned. This work remains unfinished.";
  const presence = taskBoardAgentPresence(task);
  if (presence === "stale") return "The Agent heartbeat is delayed. This work remains unfinished.";
  if (presence === "offline") return "The Agent connection is not confirmed. This work remains unfinished.";
  if (presence === "unknown") return "The Agent heartbeat has not been confirmed. This work remains unfinished.";
  return "The latest Agent heartbeat is current.";
}

export function taskWaitingMessageLabel(
  task: Pick<TaskBoardItem, "unreadUserMessageCount">,
): string | null {
  const count = task.unreadUserMessageCount;
  if (count <= 0) return null;
  return `${count} waiting message${count === 1 ? "" : "s"}`;
}

export function taskCoordinationPendingLabel(
  task: Pick<TaskBoardItem, "coordinationPendingCount">,
): string | null {
  const count = task.coordinationPendingCount;
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error("Task coordination pending count is invalid.");
  }
  return count === 0 ? null : `${count} coordination pending`;
}
export function taskMatchesBoardLane(
  task: TaskBoardItem,
  lane: TaskBoardLane,
  now = Date.now(),
): boolean {
  return lane === "all" || taskBoardLane(task, now) === lane;
}

export function taskBoardCounts(
  tasks: readonly TaskBoardItem[],
  now = Date.now(),
): TaskBoardCounts {
  const counts = {
    current: 0,
    attention: 0,
    unfinished: 0,
    history: 0,
    activity: 0,
    all: tasks.length,
  };
  for (const task of tasks) counts[taskBoardLane(task, now)] += 1;
  return counts;
}

/** Recency is stable through polls, heartbeat renewal and changes in Agent presence. */
export function compareTaskBoardTasks(
  left: TaskBoardItem,
  right: TaskBoardItem,
): number {
  const leftAt = taskBusinessUpdatedAt(left);
  const rightAt = taskBusinessUpdatedAt(right);
  const difference = (rightAt === null ? 0 : Date.parse(rightAt)) -
    (leftAt === null ? 0 : Date.parse(leftAt));
  return difference !== 0 ? difference : left.id.localeCompare(right.id);
}
