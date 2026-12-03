import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { projectTaskExecution, taskExecutionElapsedMs, type DesktopTaskExecution, type DesktopTaskSummary } from "@sovereign/control-plane-contract";
import { TaskStatementCache } from "./task-statement-cache.js";
import { TASK_SESSION_LEASE_TABLE, type TaskSessionLeaseStore } from "./task-session-leases.js";
import { isTaskActivityIgnoredTool } from "./task-activity-policy.js";
import type { TaskActivityStartInput } from "./task-registry-model.js";
import type { TaskToolExecutionCompletionEvidence } from "./task-tool-execution-evidence.js";

/** No native turn producer exists in the MCP transport. Observed rounds expire independently of heartbeats. */
export const TASK_EXECUTION_OBSERVATION_MS = 5 * 60_000;
const TABLE = "task_execution_rounds_v1";
const ACTIVE = new Set(["queued", "planning", "running"]);
const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);
interface ExecutionRecord extends DesktopTaskExecution {
  readonly taskId: string;
  readonly principalId: string;
  readonly sessionId: string;
  readonly sessionEpoch: number;
  readonly activeTools: readonly string[];
}
export interface NativeTaskTurnEvent {
  readonly taskId: string;
  readonly turnId: string;
  readonly phase: "started" | "observed" | "paused" | "resumed" | "completed";
  readonly observedAt: string;
  /** Required on started; supplied only by a provider's verified native event. */
  readonly startedAt?: string;
}
export interface TaskExecutionRow { readonly execution_json?: string | null }

/** One correlated lookup, shared by detail/list reads. Private binding fields never leave this module. */
export function taskExecutionProjection(taskAlias = "t"): string {
  return `(SELECT e.record_json FROM ${TABLE} e WHERE e.task_id = ${taskAlias}.id ORDER BY e.rowid DESC LIMIT 1) AS execution_json`;
}
export function taskExecutionFromRow(row: TaskExecutionRow, now = Date.now()): DesktopTaskExecution | null {
  if (!row.execution_json) return null;
  const { id, agentId, source, nativeTurnId, state, reason, startedAt, elapsedMs, runningSince, runningUntil, lastObservedAt, endedAt } =
    JSON.parse(row.execution_json) as ExecutionRecord;
  return projectTaskExecution({ id, agentId, source, nativeTurnId, state, reason, startedAt, elapsedMs, runningSince, runningUntil, lastObservedAt, endedAt }, now);
}
/** SQLite uses the same state/deadline rule as projectTaskExecution, with the caller's timestamp. */
export function taskExecutionRunningSql(nowExpression: string, column = "execution_json"): string {
  return `json_extract(${column}, '$.state') = 'running' AND json_extract(${column}, '$.runningUntil') > ${nowExpression}`;
}

/** Persistent round history and current intervals. Generic lease activity never starts or resumes it. */
export class TaskExecutions {
  readonly #statements: TaskStatementCache;
  constructor(database: DatabaseSync, readonly leases: TaskSessionLeaseStore) {
    this.#statements = new TaskStatementCache(database);
    database.exec(`
      CREATE TABLE IF NOT EXISTS ${TABLE} (
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, record_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_task_execution_rounds_task ON ${TABLE}(task_id);
      CREATE INDEX IF NOT EXISTS idx_task_execution_rounds_running ON ${TABLE}(task_id) WHERE json_extract(record_json, '$.state') = 'running';
    `);
    // After an unclean restart only the last actual observation is known. Never count unknown downtime.
    for (const row of this.#running()) this.#freeze(row, "offline", "runtime-restarted", row.lastObservedAt);
  }
  #latest(taskId: string): ExecutionRecord | null {
    const row = this.#statements.prepare(`SELECT record_json FROM ${TABLE} WHERE task_id = ? ORDER BY rowid DESC LIMIT 1`).get(taskId) as { record_json: string } | undefined;
    return row ? JSON.parse(row.record_json) as ExecutionRecord : null;
  }
  #running(): ExecutionRecord[] {
    return (this.#statements.prepare(`SELECT record_json FROM ${TABLE} WHERE json_extract(record_json, '$.state') = 'running'`).all() as unknown as { record_json: string }[])
      .map(row => JSON.parse(row.record_json) as ExecutionRecord);
  }
  #save(row: ExecutionRecord): void {
    this.#statements.prepare(`INSERT INTO ${TABLE}(id, task_id, record_json) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET record_json = excluded.record_json`).run(row.id, row.taskId, JSON.stringify(row));
  }
  #binding(task: Pick<DesktopTaskSummary, "id"> & { readonly agent: Pick<DesktopTaskSummary["agent"], "id" | "principalId"> }, sessionId: string | null | undefined, at: string): number | null {
    if (!sessionId || !task.agent.id || !task.agent.principalId ||
      !this.leases.hasLiveCurrentSession(task.id, task.agent.principalId, sessionId, at)) return null;
    const row = this.#statements.prepare(`SELECT created_at_unix_ms FROM ${TASK_SESSION_LEASE_TABLE}
      WHERE task_id = ? AND session_id = ? AND agent_id = ? AND principal_id = ? AND closed_at_unix_ms IS NULL
      ORDER BY created_at_unix_ms DESC LIMIT 1`).get(task.id, sessionId, task.agent.id, task.agent.principalId) as { created_at_unix_ms: number } | undefined;
    return row?.created_at_unix_ms ?? null;
  }
  #sameOwner(row: ExecutionRecord, task: DesktopTaskSummary): boolean {
    return row.agentId === task.agent.id && row.principalId === task.agent.principalId;
  }
  #freeze(row: ExecutionRecord, state: "paused" | "offline" | "finished", reason: DesktopTaskExecution["reason"], at: string): ExecutionRecord {
    const stop = Math.max(Date.parse(row.startedAt), Date.parse(at));
    const result: ExecutionRecord = { ...row, state, reason, elapsedMs: taskExecutionElapsedMs(row, stop),
      runningSince: null, runningUntil: null, activeTools: [], endedAt: state === "finished" ? new Date(stop).toISOString() : null };
    this.#save(result);
    return result;
  }
  #new(task: DesktopTaskSummary, sessionId: string, sessionEpoch: number, at: string, source: DesktopTaskExecution["source"], nativeTurnId: string | null): ExecutionRecord {
    const prior = this.#latest(task.id);
    if (prior && prior.state !== "finished") this.#freeze(prior, "finished", "new-turn", at);
    return { id: randomUUID(), taskId: task.id, agentId: task.agent.id!, principalId: task.agent.principalId!,
      sessionId, sessionEpoch, source, nativeTurnId, state: "running", reason: null,
      startedAt: at, elapsedMs: 0, runningSince: at, runningUntil: new Date(Date.parse(at) + TASK_EXECUTION_OBSERVATION_MS).toISOString(),
      lastObservedAt: at, endedAt: null, activeTools: [] };
  }
  #observe(row: ExecutionRecord, at: string): ExecutionRecord {
    const observedAt = new Date(Math.max(Date.parse(row.lastObservedAt), Date.parse(at))).toISOString();
    return { ...row, lastObservedAt: observedAt, runningUntil: new Date(Date.parse(observedAt) + TASK_EXECUTION_OBSERVATION_MS).toISOString() };
  }

  startTool(task: DesktopTaskSummary, input: TaskActivityStartInput): void {
    if (!input.activityId || !input.sessionId || isTaskActivityIgnoredTool(input.toolName) || !ACTIVE.has(task.status)) return;
    const epoch = this.#binding(task, input.sessionId, input.startedAt);
    if (epoch === null) return;
    let row = this.#latest(task.id);
    const same = row && this.#sameOwner(row, task) && row.sessionId === input.sessionId && row.sessionEpoch === epoch;
    if (!same || row!.state === "finished" || projectTaskExecution(row, Date.parse(input.startedAt))?.state === "offline") {
      row = this.#new(task, input.sessionId, epoch, input.startedAt, "observed-tools", null);
    } else if (row!.state === "paused") {
      // Only real work resumes an observed pause. A native pause needs a provider resume event.
      if (row!.source === "native-turn") return;
      row = { ...row!, state: "running", reason: null, runningSince: input.startedAt, endedAt: null };
    }
    if (row!.activeTools.includes(input.activityId)) return;
    this.#save({ ...this.#observe(row!, input.startedAt), activeTools: [...row!.activeTools, input.activityId] });
  }
  completeTool(task: DesktopTaskSummary, sessionId: string | null | undefined, at: string, evidence?: TaskToolExecutionCompletionEvidence): void {
    if (!evidence || isTaskActivityIgnoredTool(evidence.toolName)) return;
    const row = this.#latest(task.id);
    if (!row || row.state !== "running" || !this.#sameOwner(row, task) || row.sessionId !== sessionId ||
      !row.activeTools.includes(evidence.activityId) || this.#binding(task, sessionId, at) !== row.sessionEpoch) return;
    // A matching completion is direct proof of a long tool interval, including overlapping tools.
    this.#save({ ...this.#observe(row, at), activeTools: row.activeTools.filter(id => id !== evidence.activityId) });
  }
  /** A live transport can sustain an actually in-flight tool, never an idle, paused or expired round. */
  touchActiveSession(principalId: string, sessionId: string, at: string): void {
    for (const row of this.#running()) {
      if (row.principalId !== principalId || row.sessionId !== sessionId || row.activeTools.length === 0 ||
        projectTaskExecution(row, Date.parse(at))?.state !== "running") continue;
      const owner = { id: row.taskId, agent: { id: row.agentId, principalId } };
      if (this.#binding(owner, sessionId, at) !== row.sessionEpoch) continue;
      const until = new Date(Date.parse(at) + TASK_EXECUTION_OBSERVATION_MS).toISOString();
      if (row.runningUntil === null || until > row.runningUntil) this.#save({ ...row, runningUntil: until });
    }
  }
  status(taskId: string, status: string, at: string): void {
    const row = this.#latest(taskId);
    if (!row || row.state === "finished") return;
    if (TERMINAL.has(status)) this.#freeze(row, "finished", "task-ended", at);
    else if (status === "waiting-user" || status === "blocked") this.#freeze(row, "paused", "task-paused", at);
  }
  ownerChanged(taskId: string, at: string): void {
    const row = this.#latest(taskId);
    if (row && row.state !== "finished") this.#freeze(row, "finished", "owner-changed", at);
  }
  closeSession(principalId: string, sessionId: string, at: string): void {
    for (const row of this.#running()) if (row.principalId === principalId && row.sessionId === sessionId) this.#freeze(row, "offline", "session-closed", at);
  }
  sweep(at: string): boolean {
    const expired = this.#running().filter(row => row.runningUntil !== null && row.runningUntil <= at);
    for (const row of expired) this.#freeze(row, "offline", "observation-expired", row.runningUntil!);
    return expired.length > 0;
  }
  close(at: string): void {
    for (const row of this.#running()) this.#freeze(row, "offline", "runtime-stopped", at);
  }

  /** Trusted host integration only. It is deliberately absent from Task tools and heartbeat schemas. */
  nativeTurn(task: DesktopTaskSummary, sessionId: string, event: NativeTaskTurnEvent): void {
    if (!event.turnId.trim() || !Number.isFinite(Date.parse(event.observedAt)) || !ACTIVE.has(task.status)) return;
    const epoch = this.#binding(task, sessionId, event.observedAt);
    if (epoch === null) return;
    let row = this.#latest(task.id);
    const sameTurn = row?.source === "native-turn" && row.nativeTurnId === event.turnId && this.#sameOwner(row, task);
    if (event.phase === "started") {
      if (sameTurn) return; // Duplicate starts must not reset a round or resume a completed one.
      if (!event.startedAt || !Number.isFinite(Date.parse(event.startedAt)) || Date.parse(event.startedAt) > Date.parse(event.observedAt)) return;
      row = this.#new(task, sessionId, epoch, event.startedAt, "native-turn", event.turnId);
      this.#save(this.#observe(row, event.observedAt));
    } else if (sameTurn && row!.state !== "finished") {
      if (event.phase === "completed") this.#freeze(row!, "finished", "turn-ended", event.observedAt);
      else if (event.phase === "paused") this.#freeze(row!, "paused", "task-paused", event.observedAt);
      else if (event.phase === "resumed") {
        const frozen = projectTaskExecution(row, Date.parse(event.observedAt))!;
        this.#save(this.#observe({ ...row!, ...frozen, sessionId, sessionEpoch: epoch, state: "running", reason: null,
          runningSince: frozen.state === "running" ? frozen.runningSince : event.observedAt }, event.observedAt));
      } else if (projectTaskExecution(row, Date.parse(event.observedAt))?.state === "running") this.#save(this.#observe(row!, event.observedAt));
    }
  }
}
