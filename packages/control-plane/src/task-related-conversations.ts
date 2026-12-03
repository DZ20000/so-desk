import type { DatabaseSync } from "node:sqlite";
import { canonicalTaskConversationUrl, type DesktopTaskRelatedConversation, type DesktopTaskRelatedConversationInput, type TaskContinuationTarget } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";
import { z } from "zod";
import type { TaskStatementCache } from "./task-statement-cache.js";

const kinds = ["codex", "chatgpt"] as const;
const maximumUrl = 2_048;
const maximumTitle = 200;

export const taskRelatedConversationSchema = z.object({
  kind: z.enum(kinds),
  url: z.string().min(1).max(maximumUrl),
  title: z.string().trim().min(1).max(maximumTitle),
}).strict();

export const taskRelatedConversationProperty = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "url", "title"],
  properties: {
    kind: { type: "string", enum: kinds },
    url: { type: "string", minLength: 1, maxLength: maximumUrl },
    title: { type: "string", minLength: 1, maxLength: maximumTitle },
  },
  description: "Explicit link to the conversation using this Task. Supply only a known Codex or ChatGPT conversation URL. When this client can verify its own native link, include it on the next normal heartbeat; otherwise omit it. This stores history only.",
};

function conversation(input: DesktopTaskRelatedConversationInput): DesktopTaskRelatedConversationInput {
  const parsed = taskRelatedConversationSchema.safeParse(input);
  if (!parsed.success) throw new RuntimeError("INVALID_INPUT", "The related conversation is invalid.", 400);
  const { kind, url, title } = parsed.data;
  const canonical = canonicalTaskConversationUrl(kind, url);
  if (canonical === undefined || /[\u0000-\u001f\u007f]/u.test(title)) {
    throw new RuntimeError("INVALID_INPUT", "Use a valid Codex or ChatGPT conversation address and title.", 400);
  }
  return { kind, title, url: canonical };
}

export class TaskRelatedConversations {
  constructor(database: DatabaseSync, readonly statements: TaskStatementCache) {
    database.exec(`
      CREATE TABLE IF NOT EXISTS task_related_conversations_v1 (
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('codex', 'chatgpt')),
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        last_used_at TEXT NOT NULL,
        PRIMARY KEY (task_id, url)
      ) STRICT;
    `);
  }

  /** Called in the successful Task mutation's transaction. */
  record(taskId: string, input: DesktopTaskRelatedConversationInput | undefined, at: string): void {
    if (input === undefined) return;
    const { kind, url, title } = conversation(input);
    const latest = this.statements.prepare(
      "SELECT MAX(last_used_at) AS lastUsedAt FROM task_related_conversations_v1 WHERE task_id = ?",
    ).get(taskId) as { lastUsedAt: string | null };
    const now = Date.parse(at);
    const previous = latest.lastUsedAt === null ? -Infinity : Date.parse(latest.lastUsedAt);
    const lastUsedAt = new Date(Math.max(now, previous + 1)).toISOString();
    this.statements.prepare(`
      INSERT INTO task_related_conversations_v1 (task_id, kind, url, title, last_used_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(task_id, url) DO UPDATE SET title = excluded.title, last_used_at = excluded.last_used_at
    `).run(taskId, kind, url, title, lastUsedAt);
  }

  /** Verified selection or accepted delivery; caller owns the transaction. */
  recordTarget(taskId: string, target: TaskContinuationTarget, at: string): void {
    const address = (target.kind === "chatgpt" ? "https://chatgpt.com/c/" : "codex://threads/") + target.threadId;
    const url = canonicalTaskConversationUrl(target.kind, address);
    if (url === undefined) return;
    const existing = this.list(taskId).find(link => link.url === url);
    this.record(taskId, { kind: target.kind, url, title: existing?.title ?? url }, at);
  }

  /** Startup migration of the existing local-system evidence format; caller owns the transaction. */
  backfillVerifiedNotes(): void {
    const notes = this.statements.prepare(`
      SELECT task_id, content, created_at FROM task_messages
      WHERE role = 'system' AND agent_id IS NULL AND agent_name IS NULL
        AND (content LIKE ? OR content LIKE ?)
    `).all("已核实用过这张任务的对话\n%", "已核实用过这张任务的对话\r\n%") as {
      task_id: string; content: string; created_at: string;
    }[];
    for (const note of notes) {
      const [prefix, title, url] = note.content.split(/\r?\n/u);
      const kind = url?.startsWith("codex://") ? "codex" : "chatgpt";
      if (prefix !== "已核实用过这张任务的对话" || !title || title.trim() !== title || title.length > maximumTitle ||
          /[\u0000-\u001f\u007f]/u.test(title) || !url || canonicalTaskConversationUrl(kind, url) !== url ||
          !Number.isFinite(Date.parse(note.created_at))) continue;
      const existing = this.statements.prepare("SELECT last_used_at FROM task_related_conversations_v1 WHERE task_id = ? AND url = ?")
        .get(note.task_id, url) as { last_used_at: string } | undefined;
      if (existing !== undefined && Date.parse(existing.last_used_at) >= Date.parse(note.created_at)) continue;
      this.statements.prepare(`
        INSERT INTO task_related_conversations_v1 (task_id, kind, url, title, last_used_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(task_id, url) DO UPDATE SET title = excluded.title, last_used_at = excluded.last_used_at
      `).run(note.task_id, kind, url, title, note.created_at);
    }
  }

  list(taskId: string): readonly DesktopTaskRelatedConversation[] {
    return this.statements.prepare(`
      SELECT kind, url, title, last_used_at AS lastUsedAt
      FROM task_related_conversations_v1 WHERE task_id = ?
      ORDER BY last_used_at DESC, url
    `).all(taskId) as unknown as DesktopTaskRelatedConversation[];
  }
}
