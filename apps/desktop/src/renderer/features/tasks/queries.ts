import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { DesktopTaskDetail, DesktopTaskListItem, DesktopTaskWorkspaceSnapshot, TaskCoordinationOperatorInbox } from "../../../shared.js";
import { desktopApi } from "../../platform/bridge.js";
import { queryClient, queryKeys, usePollingInterval } from "../../state/query.js";
import { readRuntimeEpoch, useRuntimeEpoch } from "../../state/runtime-state.js";
import { createStore, useStore } from "../../state/store.js";
import { assertTaskDetailIntegrity } from "../../task-detail-integrity.js";
import { TaskWorkspaceSnapshotAssembler } from "../../task-workspace-pagination.js";
import { validateTaskCoordinationInbox } from "./coordination-integrity.js";

/** The newest window of a conversation; older messages are paged explicitly (history.ts). */
export const DETAIL_MESSAGE_LIMIT = 300;
/** The registry is global, but cached reads never cross a real runtime lifecycle generation. */
export function taskWorkspaceQueryKey(epoch = readRuntimeEpoch()) {
  return [...queryKeys.tasksWorkspace("all"), epoch] as const;
}
export function taskDetailQueryKey(taskId: string, epoch = readRuntimeEpoch()) {
  return [...queryKeys.taskDetail(taskId), epoch] as const;
}
export function taskCoordinationQueryKey(taskId: string, epoch = readRuntimeEpoch()) {
  return [...queryKeys.taskCoordination(taskId), epoch] as const;
}

export interface ReadContext { readonly epoch: number; readonly signal: AbortSignal }
const TASK_READ_TIMEOUT_MS = 10_000;

function assertCurrentRead({ epoch, signal }: ReadContext): void {
  signal.throwIfAborted();
  if (epoch !== readRuntimeEpoch()) throw new Error("The runtime changed while task data was loading.");
}

/**
 * IPC has no transport cancellation parameter. Consume TanStack's signal and stop awaiting the
 * abandoned read; its eventual result cannot enter the cache. The deadline retains the old
 * task/coordination loader's bounded failure behavior without retrying any operation.
 */
export async function readInEpoch<T>(context: ReadContext, read: () => Promise<T>): Promise<T> {
  assertCurrentRead(context);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const interrupted = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("Task data read timed out.")), TASK_READ_TIMEOUT_MS);
    onAbort = () => reject(context.signal.reason ?? new DOMException("Task data read was cancelled.", "AbortError"));
    context.signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const value = await Promise.race([read(), interrupted]);
    assertCurrentRead(context);
    return value;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort !== undefined) context.signal.removeEventListener("abort", onAbort);
  }
}

export interface TaskEntry {
  readonly task: DesktopTaskListItem;
  readonly projectId: string;
  readonly projectName: string;
  readonly projectRoot: string;
}

/** Reads every page with the existing bounded assembler; a revision change restarts the read. */
async function readCompleteWorkspace(context: ReadContext): Promise<DesktopTaskWorkspaceSnapshot> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const assembler = new TaskWorkspaceSnapshotAssembler();
    let offset = 0;
    let retry = false;
    for (let page = 0; page < 64; page += 1) {
      const result = assembler.addPage(await readInEpoch(context, () => desktopApi().getTaskWorkspace(offset, 64)));
      if (result.kind === "retry") { retry = true; break; }
      if (result.kind === "complete") return result.snapshot;
      offset = result.nextOffset;
    }
    if (!retry) throw new Error("Task workspace pagination exceeded its bounded page count.");
  }
  throw new Error("Tasks changed repeatedly while the workspace snapshot was loading.");
}

function flatten(snapshot: DesktopTaskWorkspaceSnapshot | undefined): readonly TaskEntry[] {
  if (snapshot === undefined) return [];
  return snapshot.projects.flatMap((project) => project.tasks.map((task) => ({
    task, projectId: project.id, projectName: project.name, projectRoot: project.root,
  })));
}

export function errorMessage(error: unknown): string | null {
  if (error === null || error === undefined) return null;
  return error instanceof Error ? error.message : String(error);
}

export interface TaskWorkspaceView {
  readonly snapshot: DesktopTaskWorkspaceSnapshot | null;
  readonly entries: readonly TaskEntry[];
  /** The latest read failed; previous entries stay visible and must not be shown as "no tasks". */
  readonly error: string | null;
  readonly loading: boolean;
  readonly fetching: boolean;
  readonly updatedAt: number;
  refresh(): Promise<void>;
}

/**
 * The shell is the single polling owner (`owner: true`). Other readers share the cache and never
 * add their own timers, so hidden keep-mounted pages do not multiply requests.
 */
export function useTaskWorkspace(options: { readonly owner?: boolean | undefined } = {}): TaskWorkspaceView {
  const owner = options.owner === true;
  const epoch = useRuntimeEpoch();
  const key = taskWorkspaceQueryKey(epoch);
  const interval = usePollingInterval(owner);
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => readCompleteWorkspace({ epoch, signal }),
    refetchInterval: owner ? interval : false,
    refetchOnMount: owner,
  });
  const entries = useMemo(() => flatten(query.data), [query.data]);
  return {
    snapshot: query.data ?? null,
    entries,
    error: query.isError ? errorMessage(query.error) : null,
    loading: query.isPending,
    fetching: query.isFetching,
    updatedAt: query.dataUpdatedAt,
    refresh: async () => { await queryClient.invalidateQueries({ queryKey: key }); },
  };
}

/** The last loaded entries, for keyboard commands outside React rendering. */
export function readCachedTaskEntries(): readonly TaskEntry[] {
  return flatten(queryClient.getQueryData<DesktopTaskWorkspaceSnapshot>(taskWorkspaceQueryKey()));
}

export async function refreshTaskWorkspace(): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: taskWorkspaceQueryKey() });
}

export function findTaskEntry(entries: readonly TaskEntry[], taskId: string | null | undefined): TaskEntry | null {
  if (taskId === null || taskId === undefined) return null;
  return entries.find((entry) => entry.task.id === taskId) ?? null;
}

/** After a send, the conversation polls at 1 s for 30 s, then returns to the operator's interval. */
const boosted = createStore<Readonly<Record<string, number>>>({});
export function boostTaskPolling(taskId: string, durationMs = 30_000): void {
  const until = Date.now() + durationMs;
  boosted.set((current) => ({ ...current, [taskId]: until }));
  window.setTimeout(() => {
    boosted.set((current) => {
      if ((current[taskId] ?? 0) > Date.now()) return current;
      return Object.fromEntries(Object.entries(current).filter(([id]) => id !== taskId));
    });
  }, durationMs + 50);
}

async function readDetail(taskId: string, context: ReadContext): Promise<DesktopTaskDetail> {
  const detail = await readInEpoch(context, () => desktopApi().getTaskDetail(taskId, DETAIL_MESSAGE_LIMIT));
  assertTaskDetailIntegrity(taskId, detail);
  return detail;
}

/** A small, independent preview read. Its result never enters the conversation detail cache. */
export async function readTaskPreviewDetail(taskId: string, context: ReadContext): Promise<DesktopTaskDetail> {
  const detail = await readInEpoch(context, () => desktopApi().getTaskDetail(taskId, 1));
  assertTaskDetailIntegrity(taskId, detail);
  if (detail.messages.length > 1) throw new Error("Task preview exceeded its bounded message window.");
  return detail;
}

export async function readTaskPlanPreview(taskId: string, context: ReadContext): Promise<DesktopTaskDetail["task"]> {
  return (await readTaskPreviewDetail(taskId, context)).task;
}

export interface TaskDetailView {
  readonly detail: DesktopTaskDetail | null;
  readonly error: string | null;
  readonly loading: boolean;
  readonly fetching: boolean;
  readonly updatedAt: number;
  refresh(): Promise<void>;
}

/** Polls the open conversation only while it is the active, visible surface. */
export function useTaskDetail(taskId: string | null, options: { readonly active: boolean }): TaskDetailView {
  const epoch = useRuntimeEpoch();
  const key = taskDetailQueryKey(taskId ?? "none", epoch);
  const boostedUntil = useStore(boosted)[taskId ?? ""] ?? 0;
  const interval = usePollingInterval(options.active && taskId !== null, boostedUntil > Date.now() ? 1000 : undefined);
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => readDetail(taskId!, { epoch, signal }),
    enabled: options.active && taskId !== null,
    refetchInterval: interval,
  });
  return {
    detail: taskId === null ? null : query.data ?? null,
    error: query.isError ? errorMessage(query.error) : null,
    loading: taskId !== null && query.isPending,
    fetching: query.isFetching,
    updatedAt: query.dataUpdatedAt,
    refresh: async () => { if (taskId !== null) await queryClient.invalidateQueries({ queryKey: key }); },
  };
}

/** Observes the cached detail without fetching or polling (band title, inspector). */
export function useCachedTaskDetail(taskId: string | null): DesktopTaskDetail | null {
  const epoch = useRuntimeEpoch();
  const query = useQuery({
    queryKey: taskDetailQueryKey(taskId ?? "none", epoch),
    queryFn: ({ signal }) => readDetail(taskId!, { epoch, signal }),
    enabled: false,
  });
  return taskId === null ? null : query.data ?? null;
}

/** A fresh, validated read for explicit history review; never used to retry a write. */
export async function readFreshTaskDetail(taskId: string): Promise<DesktopTaskDetail> {
  const epoch = readRuntimeEpoch();
  const key = taskDetailQueryKey(taskId, epoch);
  // A review must not reuse a poll dispatched before the uncertain send being reviewed.
  await queryClient.cancelQueries({ queryKey: key, exact: true });
  if (epoch !== readRuntimeEpoch()) throw new Error("The runtime changed before task review.");
  return queryClient.fetchQuery({
    queryKey: key,
    queryFn: ({ signal }) => readDetail(taskId, { epoch, signal }),
    staleTime: 0,
  });
}

/** One validated, bounded read shared by the latest query and explicit history pagination. */
export async function readTaskCoordinationPage(
  taskId: string,
  beforeSequence: number | undefined,
  context: ReadContext,
): Promise<TaskCoordinationOperatorInbox> {
  if (beforeSequence !== undefined && (!Number.isSafeInteger(beforeSequence) || beforeSequence <= 0)) {
    throw new Error("Coordination inbox request cursor is invalid.");
  }
  const inbox = await readInEpoch(context, () => desktopApi().getTaskCoordinationInbox(taskId, beforeSequence, 50));
  validateTaskCoordinationInbox(taskId, inbox);
  if (inbox.messages.length > 50) throw new Error("Coordination inbox exceeded the requested page size.");
  if (beforeSequence !== undefined &&
    ((inbox.lastSequence !== null && inbox.lastSequence >= beforeSequence) ||
      (inbox.nextBeforeSequence !== null && inbox.nextBeforeSequence >= beforeSequence))) {
    throw new Error("Coordination inbox cursor did not move backwards.");
  }
  return inbox;
}

export function useTaskCoordination(taskId: string, options: { readonly active: boolean }) {
  const epoch = useRuntimeEpoch();
  const interval = usePollingInterval(options.active);
  return useQuery<TaskCoordinationOperatorInbox>({
    queryKey: taskCoordinationQueryKey(taskId, epoch),
    queryFn: ({ signal }) => readTaskCoordinationPage(taskId, undefined, { epoch, signal }),
    enabled: options.active,
    refetchInterval: interval,
  });
}
