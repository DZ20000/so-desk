import { createHash } from "node:crypto";
import type { DesktopTaskHistory, DesktopTaskMessage } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";
import { boundedMessagePage, messageFromRow, MAX_TASK_MESSAGE_PAGE_BYTES, type MessageRow } from "./task-registry-model.js";
import type { TaskStatementCache } from "./task-statement-cache.js";

/** SQL fragments are chosen by trusted callers; never interpolate request data. */
export function taskHistorySourcesSql(rootIdExpression: "?" | "t.id" = "?"): string {
  return `WITH RECURSIVE history(id) AS (
  SELECT id FROM tasks WHERE id = ${rootIdExpression}
  UNION SELECT child.id FROM task_history_merges_v1 relation
    JOIN history parent ON relation.target_task_id = parent.id
    JOIN tasks child ON child.id = relation.source_task_id
    JOIN tasks root ON root.id = ${rootIdExpression}
    WHERE child.archived_at IS NOT NULL AND child.merged_into_task_id = relation.target_task_id
      AND child.principal_id IS root.principal_id
)`;
}
const sourcesSql = taskHistorySourcesSql();
type Anchor = readonly [string, string, number, string];
interface HistorySelection { readonly authorAgentId?: string; readonly latest: boolean; }
const keyOf = (message: DesktopTaskMessage): Anchor => [message.createdAt, message.taskId, message.sequence, message.id];

/** Merge is a read relation. Original Tasks, messages, sequence spaces and attachment grants stay intact. */
export class TaskMergedHistory {
  constructor(readonly statements: TaskStatementCache) {
    statements.prepare(`CREATE TABLE IF NOT EXISTS task_history_merges_v1 (
      source_task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      target_task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      merged_at TEXT NOT NULL,
      CHECK(source_task_id <> target_task_id)
    )`).run();
    statements.prepare("CREATE INDEX IF NOT EXISTS task_history_merges_target ON task_history_merges_v1(target_task_id)").run();
    statements.prepare("CREATE INDEX IF NOT EXISTS task_messages_history_order ON task_messages(created_at, task_id, sequence, id)").run();
  }

  sourceIds(taskId: string): string[] {
    return (this.statements.prepare(sourcesSql + " SELECT id FROM history ORDER BY id").all(taskId, taskId) as { id: string }[]).map(row => row.id);
  }

  message(taskId: string, messageId: string): DesktopTaskMessage | null {
    const row = this.statements.prepare("SELECT * FROM task_messages WHERE id = ?").get(messageId) as unknown as MessageRow | undefined;
    return row && this.includes(taskId, row.task_id) ? messageFromRow(row) : null;
  }

  includes(taskId: string, sourceTaskId: string): boolean { return this.sourceIds(taskId).includes(sourceTaskId); }

  link(source: string, target: string, now: string): void {
    if (source === target || this.includes(source, target)) throw new RuntimeError("INVALID_INPUT", "Task history cannot contain a merge cycle.", 400);
    this.statements.prepare("INSERT INTO task_history_merges_v1(source_task_id, target_task_id, merged_at) VALUES (?, ?, ?)").run(source, target, now);
  }

  unlink(source: string): void {
    this.statements.prepare("DELETE FROM task_history_merges_v1 WHERE source_task_id = ?").run(source);
  }

  coverage(taskId: string, taskOnly = false): DesktopTaskHistory {
    const availableSourceTaskIds = this.sourceIds(taskId);
    const sourceTaskIds = taskOnly ? [taskId] : availableSourceTaskIds;
    const row = taskOnly
      ? this.statements.prepare("SELECT COUNT(*) AS total, SUM(role = 'user' AND acknowledged_at IS NULL) AS pending FROM task_messages WHERE task_id = ?").get(taskId)
      : this.statements.prepare(sourcesSql + " SELECT COUNT(*) AS total, SUM(m.role = 'user' AND m.acknowledged_at IS NULL) AS pending FROM task_messages m JOIN history h ON h.id = m.task_id").get(taskId, taskId);
    const counts = row as { total: number; pending: number | null };
    return {
      coverage: taskOnly ? "task-only" : "merged", sourceTaskIds, availableSourceTaskIds,
      version: createHash("sha256").update(JSON.stringify([taskId, sourceTaskIds])).digest("hex"),
      messageCount: counts.total, unreadUserMessageCount: counts.pending ?? 0,
    };
  }

  private cursor(taskId: string, history: DesktopTaskHistory, message: DesktopTaskMessage, selection?: HistorySelection): string {
    return Buffer.from(JSON.stringify({ v: 1, taskId, scope: history.version, key: keyOf(message), ...(selection === undefined ? {} : { selection }) }), "utf8").toString("base64url");
  }

  private anchor(taskId: string, history: DesktopTaskHistory, cursor: string, selection?: HistorySelection): Anchor | null {
    if (cursor === "start") return null;
    let data: { v?: unknown; taskId?: unknown; scope?: unknown; key?: unknown; selection?: unknown };
    try {
      if (!cursor || cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/u.test(cursor)) throw new Error();
      data = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as typeof data;
      if (data === null || typeof data !== "object" || data.v !== 1 || data.taskId !== taskId || !Array.isArray(data.key)
        || data.key.length !== 4 || typeof data.key[0] !== "string" || typeof data.key[1] !== "string"
        || !Number.isSafeInteger(data.key[2]) || data.key[2] < 1 || typeof data.key[3] !== "string") throw new Error();
    } catch { throw new RuntimeError("INVALID_INPUT", "The merged-history cursor is invalid for this Task.", 400); }
    if (data.scope !== history.version) throw new RuntimeError("STALE_HASH", "Merged history sources changed. Restart this read from the latest Task detail or cursor=start.", 409);
    if (JSON.stringify(data.selection ?? null) !== JSON.stringify(selection ?? null)) {
      throw new RuntimeError("INVALID_INPUT", "This cursor belongs to another author or history selection. Start a new read.", 400);
    }
    const key = data.key as unknown as Anchor;
    const row = this.statements.prepare("SELECT task_id, sequence, created_at, agent_id FROM task_messages WHERE id = ?").get(key[3]) as { task_id: string; sequence: number; created_at: string; agent_id: string | null } | undefined;
    if (!row || !history.sourceTaskIds.includes(row.task_id) || row.task_id !== key[1] || row.sequence !== key[2] || row.created_at !== key[0] || selection?.authorAgentId !== undefined && row.agent_id !== selection.authorAgentId) {
      throw new RuntimeError("INVALID_INPUT", "The merged-history cursor does not identify a retained source message.", 400);
    }
    return key;
  }

  read(taskId: string, limit: number, direction: "asc" | "desc", cursor = "start", selection?: HistorySelection) {
    const history = this.coverage(taskId);
    const anchor = this.anchor(taskId, history, cursor, selection);
    const predicates: string[] = [];
    if (selection?.authorAgentId !== undefined) predicates.push("m.agent_id = ?");
    if (anchor !== null) predicates.push(`(m.created_at, m.task_id, m.sequence, m.id) ${direction === "asc" ? ">" : "<"} (?, ?, ?, ?)`);
    const where = predicates.length === 0 ? "" : " WHERE " + predicates.join(" AND ");
    const order = direction === "asc" ? "ASC" : "DESC";
    const rows = this.statements.prepare(sourcesSql + `
      SELECT m.* FROM task_messages m JOIN history h ON h.id = m.task_id${where}
      ORDER BY m.created_at ${order}, m.task_id ${order}, m.sequence ${order}, m.id ${order} LIMIT ?`)
      .all(taskId, taskId, ...(selection?.authorAgentId === undefined ? [] : [selection.authorAgentId]), ...(anchor ?? []), limit + 1) as unknown as MessageRow[];
    const selected = rows.slice(0, limit).map(messageFromRow);
    const projected = selected.map(message => ({ ...message, historyCursor: this.cursor(taskId, history, message, selection) }));
    const messages = boundedMessagePage(direction === "desc" ? projected.reverse() : projected, MAX_TASK_MESSAGE_PAGE_BYTES, direction === "desc");
    return { history, messages, hasMore: rows.length > messages.length };
  }
}
