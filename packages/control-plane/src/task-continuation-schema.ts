import type { DatabaseSync } from "node:sqlite";

/** Additive local-only metadata; task_messages remains the sole message body store. */
export function initializeTaskContinuationSchema(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS task_continuation_bindings_v1 (
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      generation INTEGER NOT NULL CHECK(generation > 0),
      enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
      kind TEXT CHECK(kind IN ('chatgpt', 'codex')),
      thread_id TEXT,
      host_id TEXT,
      principal_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      workspace_root TEXT NOT NULL,
      allow_aiweb_fallback INTEGER NOT NULL CHECK(allow_aiweb_fallback IN (0, 1)),
      bound_at TEXT NOT NULL,
      PRIMARY KEY(task_id, generation),
      CHECK(enabled = 0 OR (kind IS NOT NULL AND thread_id IS NOT NULL))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS task_continuation_dispatches_v1 (
      task_id TEXT NOT NULL,
      user_message_id TEXT NOT NULL REFERENCES task_messages(id) ON DELETE CASCADE,
      message_sequence INTEGER NOT NULL,
      binding_generation INTEGER NOT NULL,
      message_hash TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('queued', 'claimed', 'accepted', 'definitelyNotSent', 'unknown', 'superseded')),
      attempt_id TEXT,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      automatic_checks INTEGER NOT NULL DEFAULT 0,
      next_check_at TEXT,
      reason TEXT,
      transport TEXT CHECK(transport IN ('native', 'aiweb')),
      receipt_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(task_id, user_message_id, binding_generation),
      FOREIGN KEY(task_id, binding_generation)
        REFERENCES task_continuation_bindings_v1(task_id, generation) ON DELETE CASCADE
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_task_continuation_attempt
      ON task_continuation_dispatches_v1(attempt_id) WHERE attempt_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_task_continuation_due
      ON task_continuation_dispatches_v1(next_check_at, created_at)
      WHERE status IN ('queued', 'definitelyNotSent');
  `);
}
