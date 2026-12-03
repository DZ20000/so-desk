import type { DatabaseSync } from "node:sqlite";

export const TASK_PARTICIPANT_TABLE = "task_participants_v1";
export const TASK_OWNER_EPOCH_TABLE = "task_owner_epochs_v1";
export const MAX_CURRENT_PARTICIPANTS = 64;

export function initializeTaskParticipants(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS ${TASK_OWNER_EPOCH_TABLE} (
      task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      epoch INTEGER NOT NULL CHECK(epoch >= 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS ${TASK_PARTICIPANT_TABLE} (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      principal_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      agent_name TEXT NOT NULL,
      owner_principal_id TEXT NOT NULL,
      owner_agent_id TEXT NOT NULL,
      owner_epoch INTEGER NOT NULL CHECK(owner_epoch >= 0),
      state TEXT NOT NULL CHECK(state IN ('requested','active','revoked','closed')),
      assignment TEXT NOT NULL,
      work_status TEXT NOT NULL CHECK(work_status IN ('assigned','working','blocked','done')),
      revision INTEGER NOT NULL CHECK(revision >= 1),
      ack_sequence INTEGER NOT NULL CHECK(ack_sequence >= 0),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      approved_at TEXT,
      ended_at TEXT,
      UNIQUE(task_id, principal_id, session_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_task_participants_task ON ${TASK_PARTICIPANT_TABLE}(task_id, state, created_at, id);
    CREATE INDEX IF NOT EXISTS idx_task_participants_session ON ${TASK_PARTICIPANT_TABLE}(principal_id, session_id, state);
  `);
}
