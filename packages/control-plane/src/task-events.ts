import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { TASK_EVENT_CONDITIONS, type TaskEventCondition, type TaskEventsWaitInput, type TaskEventsWaitResult } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";
import { TaskEventCursors, taskEventConditions, type TaskEventCursor } from "./task-event-cursor.js";
import { readTaskEventState, type TaskEventState } from "./task-event-snapshot.js";

const MAX_TRACKED_TASKS = 500;
const MAX_WAITERS = 64;
const MAX_PRINCIPAL_WAITERS = 8;
interface Tracked {
  generation: string;
  state: TaskEventState;
  readonly versions: Record<TaskEventCondition, number>;
}
interface Waiter {
  readonly taskId: string;
  readonly principalId: string;
  readonly conditions: readonly TaskEventCondition[];
  readonly cursor: TaskEventCursor;
  finish(result?: TaskEventsWaitResult, error?: unknown): void;
}

/** One Registry's committed change notifications; no polling and no message queue. */
export class TaskEvents {
  readonly #database: DatabaseSync;
  readonly #authorize: (taskId: string, principalId: string) => unknown;
  readonly #cursors = new TaskEventCursors();
  readonly #tracked = new Map<string, Tracked>();
  readonly #waiters = new Set<Waiter>();
  #dataVersion: number;
  #closed = false;

  constructor(database: DatabaseSync, authorize: (taskId: string, principalId: string) => unknown) {
    this.#database = database;
    this.#authorize = authorize;
    this.#dataVersion = this.#readDataVersion();
  }
  get waiterCount(): number { return this.#waiters.size; }
  #readDataVersion(): number {
    return (this.#database.prepare("PRAGMA data_version").get() as { data_version: number }).data_version;
  }
  #observeExternalWrites(): void {
    const current = this.#readDataVersion();
    if (current === this.#dataVersion) return;
    this.#dataVersion = current;
    // Another SQLite connection did not emit our committed-change notification.
    // Invalidating generations forces a resync even if its writes reverted state.
    for (const tracked of this.#tracked.values()) tracked.generation = randomUUID();
  }
  #refresh(taskId: string): Tracked {
    const state = readTaskEventState(this.#database, taskId);
    const previous = this.#tracked.get(taskId);
    if (previous === undefined) {
      if (this.#tracked.size >= MAX_TRACKED_TASKS) {
        const idle = [...this.#tracked.keys()].find(id => ![...this.#waiters].some(waiter => waiter.taskId === id));
        if (idle === undefined) throw new RuntimeError("POLICY_DENIED", "Task event tracking capacity is exhausted.", 429);
        this.#tracked.delete(idle);
      }
      const tracked = { state, generation: randomUUID(), versions: { messages: 0, status: 0, progress: 0, activity: 0, coordination: 0 } };
      this.#tracked.set(taskId, tracked);
      return tracked;
    }
    for (const condition of TASK_EVENT_CONDITIONS) {
      if (previous.state.fingerprints[condition] !== state.fingerprints[condition]) {
        if (previous.versions[condition] === Number.MAX_SAFE_INTEGER) {
          previous.generation = randomUUID();
          previous.versions[condition] = 0;
        } else previous.versions[condition] += 1;
      }
    }
    previous.state = state;
    return previous;
  }
  #result(taskId: string, principalId: string, conditions: readonly TaskEventCondition[], tracked: Tracked,
    reason: TaskEventsWaitResult["reason"], changed: readonly TaskEventCondition[] = []): TaskEventsWaitResult {
    return {
      schemaVersion: "scr.task-events/v1", taskId, reason, changed,
      cursor: this.#cursors.encode({ generation: tracked.generation, taskId, principal: this.#cursors.principal(principalId),
        conditions, versions: conditions.map(condition => tracked.versions[condition]) }),
      snapshot: tracked.state.snapshot, generatedAt: new Date().toISOString(),
    };
  }
  #check(waiter: Omit<Waiter, "finish">, tracked: Tracked, timeout: boolean): TaskEventsWaitResult | null {
    this.#authorize(waiter.taskId, waiter.principalId);
    const { taskId, principalId, conditions, cursor } = waiter;
    if (cursor.epoch !== this.#cursors.epoch || cursor.generation !== tracked.generation) {
      return this.#result(taskId, principalId, conditions, tracked, "resync");
    }
    if (cursor.versions.some((version, index) => version > tracked.versions[conditions[index]!])) {
      throw new RuntimeError("INVALID_INPUT", "Task event cursor refers to an unavailable future version.", 400);
    }
    const changed = conditions.filter((condition, index) => tracked.versions[condition] !== cursor.versions[index]);
    return changed.length > 0 ? this.#result(taskId, principalId, conditions, tracked, "changed", changed)
      : timeout ? this.#result(taskId, principalId, conditions, tracked, "timeout") : null;
  }
  async wait(input: TaskEventsWaitInput, principalId: string, signal?: AbortSignal): Promise<TaskEventsWaitResult> {
    if (this.#closed) throw new RuntimeError("TASK_WAIT_CLOSED", "The task registry is closed.", 503);
    this.#authorize(input.taskId, principalId);
    const conditions = taskEventConditions(input.conditions);
    const timeout = input.timeoutMs ?? 25_000;
    if (!Number.isSafeInteger(timeout) || timeout < 0 || timeout > 60_000) throw new RuntimeError("INVALID_INPUT", "Task event timeout must be from 0 through 60000 ms.", 400);
    if (signal?.aborted) throw new RuntimeError("TASK_WAIT_CANCELLED", "Task event wait was cancelled.", 499);
    const cursor = input.afterCursor === undefined ? undefined : this.#cursors.decode(input.afterCursor, input.taskId, principalId, conditions);
    this.#observeExternalWrites();
    const tracked = this.#refresh(input.taskId);
    if (cursor === undefined) return this.#result(input.taskId, principalId, conditions, tracked, "snapshot");
    const context = { taskId: input.taskId, principalId, conditions, cursor };
    const immediate = this.#check(context, tracked, timeout === 0);
    if (immediate !== null) return immediate;
    if (this.#waiters.size >= MAX_WAITERS || [...this.#waiters].filter(waiter => waiter.principalId === principalId).length >= MAX_PRINCIPAL_WAITERS) {
      throw new RuntimeError("POLICY_DENIED", "Task event waiter capacity is exhausted.", 429);
    }
    return new Promise<TaskEventsWaitResult>((resolveWait, reject) => {
      let settled = false;
      const finish = (result?: TaskEventsWaitResult, error?: unknown): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", aborted);
        this.#waiters.delete(waiter);
        if (error !== undefined) reject(error); else resolveWait(result!);
      };
      const aborted = (): void => finish(undefined, new RuntimeError("TASK_WAIT_CANCELLED", "Task event wait was cancelled.", 499));
      const waiter: Waiter = { ...context, finish };
      const timer = setTimeout(() => {
        try {
          this.#observeExternalWrites();
          finish(this.#check(waiter, this.#refresh(waiter.taskId), true)!);
        } catch (error) { finish(undefined, error); }
      }, timeout);
      this.#waiters.add(waiter);
      signal?.addEventListener("abort", aborted, { once: true });
      if (signal?.aborted) aborted();
    });
  }
  /** Invoke synchronously only AFTER commit, so an A→B→A change cannot disappear. */
  changed(): void {
    if (this.#closed) return;
    try {
      this.#observeExternalWrites();
      for (const taskId of this.#tracked.keys()) {
        try { this.#refresh(taskId); }
        catch (error) {
          this.#tracked.delete(taskId);
          for (const waiter of [...this.#waiters]) if (waiter.taskId === taskId) waiter.finish(undefined, error);
        }
      }
      for (const waiter of [...this.#waiters]) {
        try {
          const result = this.#check(waiter, this.#tracked.get(waiter.taskId)!, false);
          if (result !== null) waiter.finish(result);
        } catch (error) { waiter.finish(undefined, error); }
      }
    } catch (error) {
      this.#tracked.clear();
      for (const waiter of [...this.#waiters]) waiter.finish(undefined, error);
    }
  }
  close(): void {
    this.#closed = true;
    this.#tracked.clear();
    for (const waiter of [...this.#waiters]) waiter.finish(undefined, new RuntimeError("TASK_WAIT_CLOSED", "The task registry closed during the wait.", 503));
  }
}
