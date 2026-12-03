import type { DesktopTaskListItem } from "../../../shared.js";
import { createStore, useStore } from "../../state/store.js";
import { taskActivityKind } from "../../task-board-model.js";

/**
 * Renderer-only "last seen" positions. They never change a task or its messages. The first time a
 * task is observed only a baseline is recorded, so existing history is not announced as new.
 */
const KEY = "sovereign.ui.task-seen.v1";
const LIMIT = 200;

export interface TaskSeen {
  readonly count: number;
  /** Newest message sequence the operator saw in the conversation; null for a list baseline. */
  readonly sequence: number | null;
  readonly at: number;
}
type SeenMap = Readonly<Record<string, TaskSeen>>;

function valid(value: unknown): value is TaskSeen {
  if (value === null || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return Number.isSafeInteger(entry.count) && Number.isFinite(entry.at) &&
    (entry.sequence === null || Number.isSafeInteger(entry.sequence));
}

function load(): SeenMap {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "{}");
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter((entry): entry is [string, TaskSeen] => valid(entry[1])));
  } catch {
    return {};
  }
}

const seen = createStore<SeenMap>(typeof window === "undefined" ? {} : load());

function commit(next: Record<string, TaskSeen>): void {
  const ids = Object.keys(next);
  if (ids.length > LIMIT) {
    ids.sort((left, right) => next[left]!.at - next[right]!.at);
    for (const id of ids.slice(0, ids.length - LIMIT)) delete next[id];
  }
  seen.set(next);
  try { window.localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* the markers are best effort */ }
}

/** Records a baseline for work that can still change; history and automatic activity are skipped. */
export function observeTasks(tasks: readonly DesktopTaskListItem[]): void {
  const current = seen.get();
  let next: Record<string, TaskSeen> | null = null;
  for (const task of tasks) {
    if (current[task.id] !== undefined) continue;
    const kind = taskActivityKind(task);
    if (kind === "history" || kind === "activity") continue;
    next ??= { ...current };
    next[task.id] = { count: task.messageCount, sequence: null, at: Date.now() };
  }
  if (next !== null) commit(next);
}

/** Called while the conversation is visible and scrolled to its newest message. */
export function markTaskSeen(taskId: string, count: number, sequence: number | null): void {
  const previous = seen.get()[taskId];
  if (previous !== undefined && previous.count === count && previous.sequence === sequence) return;
  commit({ ...seen.get(), [taskId]: { count, sequence, at: Date.now() } });
}

/** The operator's own saved message is not news to them. */
export function noteOwnMessage(taskId: string): void {
  const previous = seen.get()[taskId];
  if (previous === undefined) return;
  commit({ ...seen.get(), [taskId]: { ...previous, count: previous.count + 1, at: Date.now() } });
}

export function readTaskSeen(taskId: string): TaskSeen | undefined {
  return seen.get()[taskId];
}

export function useTaskUnread(task: Pick<DesktopTaskListItem, "id" | "messageCount">): boolean {
  const entry = useStore(seen)[task.id];
  return entry !== undefined && task.messageCount > entry.count;
}
