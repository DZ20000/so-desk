import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { DesktopTaskContextSummary, DesktopTaskContextSummaryRequest, DesktopTaskDetail, DesktopTaskMessage } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";
import type { ToolExecutionActivityEvent } from "@sovereign/gateway/runtime";
import type { TaskSessionLeaseStore } from "./task-session-leases.js";
import { messageFromRow, type MessageRow } from "./task-registry-model.js";

const SUMMARY_AFTER_MS = 60 * 60_000;
const CONTINUOUS_GAP_MS = 2 * 60_000;
const MAX_SUMMARY_MESSAGES = 200;
const MAX_ORIGINAL_BYTES = 160_000;
interface Owner { id: string; agent_id: string; principal_id: string }
interface WindowRow {
  task_id: string; agent_id: string; principal_id: string; session_id: string;
  started: number; ended: number; active: number; interval_started: number;
}
interface SummaryRow {
  id: string; task_id: string; agent_id: string; principal_id: string; session_id: string;
  from_sequence: number | null; through_sequence: number | null;
  started_at: string; ended_at: string; active_ms: number;
  content: string | null; created_at: string | null; originals_json: string;
}
type SummaryProjection = Omit<SummaryRow, "originals_json">;
const SUMMARY_COLUMNS = "id, task_id, agent_id, principal_id, session_id, from_sequence, through_sequence, started_at, ended_at, active_ms, content, created_at";
function view(row: SummaryProjection): DesktopTaskContextSummaryRequest {
  return { id: row.id, taskId: row.task_id, agentId: row.agent_id,
    fromSequence: row.from_sequence, throughSequence: row.through_sequence,
    startedAt: row.started_at, endedAt: row.ended_at, activeDurationMs: row.active_ms };
}
function denied(): never { throw new RuntimeError("POLICY_DENIED", "Stage summary requires the current Task owner and originating live session.", 403); }

/** Observed tool execution windows only; heartbeat and idle lease time are never work. */
export class TaskContextSummaries {
  constructor(readonly database: DatabaseSync, readonly leases: TaskSessionLeaseStore, readonly onChanged: () => void = () => {}) {
    database.exec(`
      CREATE TABLE IF NOT EXISTS task_context_activity_v1 (
        task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL, principal_id TEXT NOT NULL, session_id TEXT NOT NULL,
        started INTEGER NOT NULL, ended INTEGER NOT NULL, active INTEGER NOT NULL, interval_started INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS task_context_summaries_v1 (
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL, principal_id TEXT NOT NULL, session_id TEXT NOT NULL,
        from_sequence INTEGER, through_sequence INTEGER,
        started_at TEXT NOT NULL, ended_at TEXT NOT NULL, active_ms INTEGER NOT NULL,
        content TEXT, created_at TEXT, originals_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_task_context_summaries_task ON task_context_summaries_v1(task_id, ended_at);
    `);
  }

  #owners(principalId: string, sessionId: string): Owner[] {
    const rows = this.database.prepare(`SELECT id, agent_id, principal_id FROM tasks
      WHERE principal_id = ? AND agent_id IS NOT NULL AND source != 'inferred'
      AND status NOT IN ('succeeded', 'failed', 'cancelled')`).all(principalId) as unknown as Owner[];
    return rows.filter(row => this.leases.hasLiveCurrentSession(row.id, principalId, sessionId));
  }

  observe(event: ToolExecutionActivityEvent): void {
    if (event.phase !== "completed" || !event.sessionId || !event.completedAt) return;
    let start = Date.parse(event.startedAt);
    const end = Date.parse(event.completedAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return;
    const owners = this.#owners(event.principalId, event.sessionId);
    if (owners.length !== 1) return;
    const owner = owners[0]!;
    const completed = this.database.prepare("SELECT MAX(ended_at) AS ended_at FROM task_context_summaries_v1 WHERE task_id = ? AND content IS NOT NULL").get(owner.id) as { ended_at: string | null };
    if (completed.ended_at) start = Math.max(start, Date.parse(completed.ended_at));
    if (end <= start) return;
    this.database.prepare(`DELETE FROM task_context_summaries_v1 WHERE task_id = ? AND content IS NULL
      AND (agent_id != ? OR principal_id != ? OR session_id != ?)`).run(owner.id, owner.agent_id, event.principalId, event.sessionId);
    if (this.database.prepare("SELECT 1 FROM task_context_summaries_v1 WHERE task_id = ? AND content IS NULL").get(owner.id)) return;
    const previous = this.database.prepare("SELECT * FROM task_context_activity_v1 WHERE task_id = ?").get(owner.id) as unknown as WindowRow | undefined;
    const same = previous?.session_id === event.sessionId && previous.agent_id === owner.agent_id && previous.principal_id === event.principalId;
    const priorEnd = same ? previous.ended : start;
    const gap = Math.max(0, start - priorEnd);
    const head = same && start < previous.interval_started && end >= previous.interval_started ? previous.interval_started - start : 0;
    const added = head + Math.max(0, end - Math.max(start, priorEnd)) + (same && gap <= CONTINUOUS_GAP_MS ? gap : 0);
    const active = (same ? previous.active : 0) + added;
    const started = same ? Math.min(previous.started, start) : start;
    const ended = Math.max(priorEnd, end);
    const intervalStarted = same && start <= priorEnd ? Math.min(previous.interval_started, start) : start;
    this.database.prepare(`INSERT INTO task_context_activity_v1 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(task_id) DO UPDATE SET agent_id=excluded.agent_id, principal_id=excluded.principal_id,
      session_id=excluded.session_id, started=excluded.started, ended=excluded.ended, active=excluded.active, interval_started=excluded.interval_started`)
      .run(owner.id, owner.agent_id, event.principalId, event.sessionId, started, ended, active, intervalStarted);
    if (active >= SUMMARY_AFTER_MS) this.#request(owner, event.sessionId, started, ended, active);
  }

  #request(owner: Owner, sessionId: string, started: number, ended: number, active: number): void {
    const previous = this.database.prepare("SELECT MAX(through_sequence) AS sequence FROM task_context_summaries_v1 WHERE task_id = ?").get(owner.id) as { sequence: number | null };
    const rows = this.database.prepare(`SELECT *
      FROM task_messages WHERE task_id = ? AND sequence > ? AND created_at >= ? AND created_at <= ?
      ORDER BY sequence ASC LIMIT ?`).all(owner.id, previous.sequence ?? 0, new Date(started).toISOString(), new Date(ended).toISOString(), MAX_SUMMARY_MESSAGES) as unknown as MessageRow[];
    const originals: DesktopTaskMessage[] = [];
    for (const row of rows) {
      const message = messageFromRow(row);
      // An unseen operator instruction must remain in the ordinary conversation.
      if (message.role === "user" && message.acknowledgedAt === null) break;
      if (Buffer.byteLength(JSON.stringify([...originals, message]), "utf8") > MAX_ORIGINAL_BYTES) break;
      originals.push(message);
    }
    this.database.prepare(`INSERT INTO task_context_summaries_v1
      (id, task_id, agent_id, principal_id, session_id, from_sequence, through_sequence, started_at, ended_at, active_ms, originals_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(randomUUID(), owner.id, owner.agent_id, owner.principal_id, sessionId, originals[0]?.sequence ?? null,
        originals.at(-1)?.sequence ?? null, new Date(started).toISOString(), new Date(ended).toISOString(), active, JSON.stringify(originals));
  }

  pending(principalId: string, sessionId: string | null): readonly DesktopTaskContextSummaryRequest[] {
    if (!sessionId) return [];
    const owners = this.#owners(principalId, sessionId);
    if (owners.length !== 1) return [];
    const rows = this.database.prepare(`SELECT ${SUMMARY_COLUMNS} FROM task_context_summaries_v1
      WHERE task_id = ? AND principal_id = ? AND agent_id = ? AND session_id = ? AND content IS NULL`)
      .all(owners[0]!.id, principalId, owners[0]!.agent_id, sessionId) as unknown as SummaryProjection[];
    return rows.map(view);
  }

  submitMessage(taskId: string, value: string, agentId: string, principalId: string, sessionId: string | null, hasBlocks = false): boolean {
    if (!value.startsWith("SOVEREIGN_TASK_CONTEXT_SUMMARY")) return false;
    const match = /^SOVEREIGN_TASK_CONTEXT_SUMMARY ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\r?\n([\s\S]+)$/u.exec(value);
    if (!match || hasBlocks) throw new RuntimeError("INVALID_INPUT", "Stage summary compatibility submission requires the exact marker, request id, newline and summary, without reply blocks.", 400);
    this.submit(taskId, match[1]!, agentId, principalId, sessionId, match[2]!);
    return true;
  }

  submit(taskId: string, id: string, agentId: string, principalId: string, sessionId: string | null, content: string): DesktopTaskContextSummary {
    const owners = sessionId ? this.#owners(principalId, sessionId) : [];
    if (!sessionId || owners.length !== 1 || owners[0]!.id !== taskId || owners[0]!.agent_id !== agentId) denied();
    const row = this.database.prepare(`SELECT ${SUMMARY_COLUMNS} FROM task_context_summaries_v1 WHERE id = ? AND task_id = ?`).get(id, taskId) as unknown as SummaryProjection | undefined;
    if (!row || row.principal_id !== principalId || row.agent_id !== agentId || row.session_id !== sessionId) denied();
    const text = content.trim();
    if (!text || text.length > 8000) throw new RuntimeError("INVALID_INPUT", "Stage summary must contain 1–8000 characters.", 400);
    if (row.content !== null) {
      if (row.content !== text) throw new RuntimeError("POLICY_DENIED", "A completed stage summary is immutable.", 409);
      return { ...view(row), content: row.content, createdAt: row.created_at! };
    }
    const now = new Date().toISOString();
    this.database.prepare("UPDATE task_context_summaries_v1 SET content = ?, created_at = ? WHERE id = ? AND content IS NULL").run(text, now, id);
    this.database.prepare("DELETE FROM task_context_activity_v1 WHERE task_id = ?").run(taskId);
    this.onChanged();
    return { ...view(row), content: text, createdAt: now };
  }

  list(taskId: string): readonly DesktopTaskContextSummary[] {
    const rows = this.database.prepare(`SELECT ${SUMMARY_COLUMNS} FROM task_context_summaries_v1 WHERE task_id = ? AND content IS NOT NULL ORDER BY ended_at, id`).all(taskId) as unknown as SummaryProjection[];
    return rows.map(row => ({ ...view(row), content: row.content!, createdAt: row.created_at! }));
  }

  fitDetail(detail: DesktopTaskDetail, summaries: readonly DesktopTaskContextSummary[], maxBytes: number): DesktopTaskDetail {
    let result: DesktopTaskDetail = { ...detail, contextSummaries: [], contextSummariesTruncated: summaries.length > 0 };
    for (const summary of [...summaries].reverse()) {
      const candidate = { ...detail, contextSummaries: [summary, ...result.contextSummaries!], contextSummariesTruncated: result.contextSummaries!.length + 1 < summaries.length };
      if (Buffer.byteLength(JSON.stringify(candidate, null, 2), "utf8") > maxBytes) break;
      result = candidate;
    }
    // A completely full ordinary window retains its pre-existing envelope.
    return Buffer.byteLength(JSON.stringify(result, null, 2), "utf8") <= maxBytes ? result : detail;
  }

  get(taskId: string, summaryId: string): DesktopTaskContextSummary {
    const row = this.database.prepare(`SELECT ${SUMMARY_COLUMNS} FROM task_context_summaries_v1 WHERE task_id = ? AND id = ? AND content IS NOT NULL`).get(taskId, summaryId) as unknown as SummaryProjection | undefined;
    if (!row) throw new RuntimeError("INVALID_INPUT", "Stage summary is unavailable.", 404);
    return { ...view(row), content: row.content!, createdAt: row.created_at! };
  }

  messages(taskId: string, summaryId: string, principalId: string | undefined, afterSequence = 0, limit = 100): readonly DesktopTaskMessage[] {
    const owner = this.database.prepare("SELECT principal_id FROM tasks WHERE id = ?").get(taskId) as { principal_id: string } | undefined;
    // Undefined is reserved for the native local operator's already-authorized tasks.get route.
    if (!owner || (principalId !== undefined && owner.principal_id !== principalId)) denied();
    const row = this.database.prepare("SELECT originals_json FROM task_context_summaries_v1 WHERE id = ? AND task_id = ? AND content IS NOT NULL").get(summaryId, taskId) as { originals_json: string } | undefined;
    if (!row) throw new RuntimeError("INVALID_INPUT", "Stage summary is unavailable.", 404);
    return (JSON.parse(row.originals_json) as DesktopTaskMessage[]).filter(message => message.sequence > afterSequence).slice(0, Math.max(1, Math.min(limit, 100)));
  }
}
