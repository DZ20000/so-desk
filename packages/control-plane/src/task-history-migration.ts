import type { DatabaseSync } from "node:sqlite";

/** History is durable. Page limits bound reads, never retained messages. */
export function initializeTaskHistory(database: DatabaseSync): void {
  database.exec("BEGIN IMMEDIATE;");
  try {
    database.exec(`
      -- Keep this marker while the rollback Runtime still understands the old
      -- retention policy. It prevents that Runtime from pruning newer history.
      CREATE TABLE IF NOT EXISTS task_message_retention_policy_v1 (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        preserve_history INTEGER NOT NULL CHECK (preserve_history IN (0, 1))
      ) STRICT;
      INSERT INTO task_message_retention_policy_v1 (id, preserve_history)
      VALUES (1, 1)
      ON CONFLICT(id) DO UPDATE SET preserve_history = 1;

      DROP TRIGGER IF EXISTS task_message_retention_insert_v1;
      DROP TRIGGER IF EXISTS task_message_retention_delete_v1;
      DROP TABLE IF EXISTS task_message_retention_counts_v1;
      DROP TABLE IF EXISTS task_message_retention_totals_v1;
      DROP INDEX IF EXISTS idx_task_messages_retention_order;
    `);
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
}
