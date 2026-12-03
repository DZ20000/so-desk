/** A separately observed execution round; Task.status remains the business lifecycle. */
export interface DesktopTaskExecution {
  readonly id: string;
  readonly agentId: string;
  /** Native timing requires a trusted provider turn id; tools cannot claim it. */
  readonly source: "native-turn" | "observed-tools";
  readonly nativeTurnId: string | null;
  readonly state: "running" | "paused" | "offline" | "finished";
  readonly reason: "task-paused" | "session-closed" | "observation-expired" | "runtime-stopped" | "runtime-restarted"
    | "owner-changed" | "turn-ended" | "task-ended" | "new-turn" | null;
  readonly startedAt: string;
  /** Completed running intervals only. Add the current interval with taskExecutionElapsedMs. */
  readonly elapsedMs: number;
  readonly runningSince: string | null;
  /** A work observation deadline, independent of heartbeat renewal. */
  readonly runningUntil: string | null;
  readonly lastObservedAt: string;
  readonly endedAt: string | null;
}

/** One projection is used by the server, sidebar, conversation and project counts. */
export function projectTaskExecution(
  execution: DesktopTaskExecution | null | undefined,
  now = Date.now(),
): DesktopTaskExecution | null {
  if (execution == null) return null;
  if (execution.state !== "running" || execution.runningUntil === null || now < Date.parse(execution.runningUntil)) return execution;
  return {
    ...execution, state: "offline", reason: "observation-expired",
    elapsedMs: taskExecutionElapsedMs(execution, now), runningSince: null, runningUntil: null,
  };
}

export function taskExecutionElapsedMs(execution: DesktopTaskExecution, now = Date.now()): number {
  if (execution.state !== "running" || execution.runningSince === null) return execution.elapsedMs;
  const until = execution.runningUntil === null ? now : Math.min(now, Date.parse(execution.runningUntil));
  return execution.elapsedMs + Math.max(0, until - Date.parse(execution.runningSince));
}
