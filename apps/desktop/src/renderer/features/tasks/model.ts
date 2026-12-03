import type { DesktopTaskListItem, DesktopTaskProgress } from "../../../shared.js";
import {
  compareTaskBoardTasks, taskActivityKind, taskBoardAgentPresence, taskBoardCounts, taskBoardState, taskBusinessUpdatedAt, taskHasLiveAgent,
  type TaskActivityKind, type TaskBoardCounts, type TaskBoardState,
} from "../../task-board-model.js";
import type { StatusKind } from "../../ui/index.js";
import type { TaskEntry } from "./queries.js";
import { taskInBrowseWindow } from "./task-time.js";

type BoardTask = Pick<DesktopTaskListItem, "id" | "title" | "status" | "source" | "agent" | "execution" | "lastActivityAt" | "updatedAt" | "unreadUserMessageCount" | "coordinationPendingCount">;

export { taskActivityKind, taskBoardState, taskBusinessUpdatedAt, type TaskActivityKind, type TaskBoardState };

/** Shape, color and visible state follow actual execution evidence; the stored business status is retained. */
export function taskGlyph(task: BoardTask): StatusKind {
  const kind = taskActivityKind(task);
  if (kind === "current") return taskHasLiveAgent(task) ? "live" : "unfinished";
  if (kind === "activity") return "activity";
  if (kind === "history") return "history";
  if (kind === "unfinished") return "unfinished";
  const state = taskBoardState(task);
  return state === "failed" ? "failed" : state === "blocked" ? "blocked" : "attention";
}

export type StateDetailKey =
  | "waiting-user" | "follow-up-pending" | "blocked" | "failed" | "observed-activity" | "activity-ended"
  | "succeeded" | "cancelled" | "unassigned" | "stale" | "offline" | "unknown" | "online"
  | "resumable" | "execution-paused" | "execution-unconfirmed";

/** Mirrors taskBoardStateDetail() so the explanation can be localized. */
export function stateDetailKey(task: BoardTask): StateDetailKey {
  const state = taskBoardState(task);
  if (state === "waiting-user" && task.unreadUserMessageCount > 0) return "follow-up-pending";
  switch (state) {
    case "waiting-user": case "follow-up-pending": case "blocked": case "failed":
    case "observed-activity": case "activity-ended": case "succeeded": case "cancelled":
    case "resumable": case "execution-paused": case "execution-unconfirmed":
      return state;
    default: {
      if (task.agent.id === null) return "unassigned";
      const presence = taskBoardAgentPresence(task);
      return presence === "online" ? "online" : presence;
    }
  }
}

export interface ProgressView {
  readonly current: number;
  readonly total: number;
  readonly percent: number;
  readonly label: string | null;
}

/** Only Agent-reported numbers become a percentage; nothing is estimated. */
export function progressOf(progress: DesktopTaskProgress): ProgressView | null {
  const { current, total } = progress;
  if (current === null || total === null || !Number.isFinite(current) || !Number.isFinite(total) || total <= 0 || current < 0) return null;
  const bounded = Math.min(current, total);
  return { current: bounded, total, percent: Math.round((bounded / total) * 100), label: progress.label?.trim() || null };
}

/** The best available "last seen" time: Agent activity, then heartbeat. */
export function activityTime(task: Pick<DesktopTaskListItem, "lastActivityAt" | "agent">): { readonly kind: "activity" | "heartbeat"; readonly at: string } | null {
  if (task.lastActivityAt !== null && Number.isFinite(Date.parse(task.lastActivityAt))) return { kind: "activity", at: task.lastActivityAt };
  const heartbeat = task.agent.lastHeartbeatAt;
  if (heartbeat !== null && Number.isFinite(Date.parse(heartbeat))) return { kind: "heartbeat", at: heartbeat };
  return null;
}

export interface TaskGroups {
  readonly current: readonly TaskEntry[];
  readonly attention: readonly TaskEntry[];
  /** Older unfinished work remains resumable; it is never declared complete from elapsed time. */
  readonly unfinished: readonly TaskEntry[];
}

export function taskGroups(entries: readonly TaskEntry[], now = Date.now()): TaskGroups {
  const sorted = sortEntries(entries);
  return {
    current: sorted.filter((entry) => taskActivityKind(entry.task, now) === "current"),
    attention: sorted.filter((entry) => taskActivityKind(entry.task, now) === "attention"),
    unfinished: sorted.filter((entry) => taskActivityKind(entry.task, now) === "unfinished"),
  };
}

export function sortEntries(entries: readonly TaskEntry[]): readonly TaskEntry[] {
  return [...entries].sort((left, right) => compareTaskBoardTasks(left.task, right.task));
}

/** The open conversation is a separate anchor, including terminal and locally collapsed tasks. */
export function taskNavigation(entries: readonly TaskEntry[], options: {
  readonly currentTaskId?: string | null | undefined;
  readonly collapsed?: Readonly<Record<string, true>> | undefined;
  readonly now?: number | undefined;
} = {}): {
  readonly anchor: TaskEntry | null;
  /** Formal conversations stay reachable regardless of their recorded completion state. */
  readonly conversations: readonly TaskEntry[];
  readonly conversationCount: number;
  /** Complete eligibility, before any local presentation filtering. */
  readonly counts: TaskBoardCounts;
  readonly eligibleGroups: TaskGroups;
  /** Render rows only: the separate anchor and locally collapsed tasks are removed. */
  readonly groups: TaskGroups;
} {
  const now = options.now ?? Date.now();
  const anchor = entries.find((entry) => entry.task.id === options.currentTaskId) ?? null;
  const raw = taskGroups(entries, now);
  // Home, Sidebar and Companion share a recent attention scope. The full
  // Browser keeps the recorded-state grouping, including older attention.
  const eligibleGroups: TaskGroups = {
    current: raw.current,
    attention: raw.attention.filter(entry => taskInBrowseWindow(entry.task, now)),
    unfinished: sortEntries([...raw.unfinished, ...raw.attention.filter(entry => !taskInBrowseWindow(entry.task, now))]),
  };
  const render = (rows: readonly TaskEntry[]) =>
    rows.filter(entry => entry.task.id !== anchor?.task.id && options.collapsed?.[entry.task.id] !== true);
  const formal = entries.filter(entry => entry.task.source !== "inferred");
  const conversations = formal.filter(entry => options.collapsed?.[entry.task.id] !== true || entry.task.id === anchor?.task.id)
    .sort((left, right) => {
      if (left.task.id === anchor?.task.id) return -1;
      if (right.task.id === anchor?.task.id) return 1;
      const at = (entry: TaskEntry) => Date.parse(taskBusinessUpdatedAt(entry.task) ?? "") || 0;
      return at(right) - at(left) || left.task.id.localeCompare(right.task.id);
    });
  return {
    anchor, conversations, conversationCount: formal.length,
    counts: { ...taskBoardCounts(entries.map(entry => entry.task), now),
      current: eligibleGroups.current.length, attention: eligibleGroups.attention.length, unfinished: eligibleGroups.unfinished.length },
    eligibleGroups,
    groups: { current: render(eligibleGroups.current), attention: render(eligibleGroups.attention), unfinished: render(eligibleGroups.unfinished) },
  };
}

/** The second line of a task row: current step when known, otherwise the state explanation. */
export function currentWork(task: Pick<DesktopTaskListItem, "currentStep" | "progress">): { readonly step: string | null; readonly progress: ProgressView | null } {
  const step = task.currentStep.trim();
  return { step: step.length > 0 ? step : null, progress: progressOf(task.progress) };
}
