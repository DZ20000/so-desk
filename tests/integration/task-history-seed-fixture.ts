import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

interface AssistantHistoryBatch {
  readonly taskId: string;
  readonly taskNumber: number;
  readonly count: number;
}

/**
 * Prepare synthetic history for pagination and search tests.
 * This is test setup, not a batching API. Foreign keys, transactions and normal
 * durability remain enabled; production history has no count-based expiry.
 */
export function seedAssistantHistory(
  databasePath: string,
  batches: readonly AssistantHistoryBatch[],
): void {
  assert.ok(batches.length > 0);
  assert.equal(new Set(batches.map((batch) => batch.taskId)).size, batches.length);
  const database = new DatabaseSync(databasePath);
  try {
    database.exec("PRAGMA foreign_keys = ON;");
    const durability = database.prepare("PRAGMA synchronous").get() as { synchronous: number };
    assert.equal(durability.synchronous, 2, "History setup must retain FULL synchronization");
    database.exec("BEGIN IMMEDIATE;");
    try {
      const total = database.prepare("SELECT COUNT(*) AS count FROM task_messages")
        .get() as { count: number };
      const taskQuery = database.prepare(`
        SELECT agent_id, agent_name, next_message_sequence,
          (SELECT COUNT(*) FROM task_messages WHERE task_id = tasks.id) AS count
        FROM tasks WHERE id = ?
      `);
      const plans = batches.map((batch) => {
        assert.ok(Number.isSafeInteger(batch.count) && batch.count > 0 && batch.count <= 10_000);
        assert.ok(Number.isSafeInteger(batch.taskNumber) && batch.taskNumber > 0);
        const task = taskQuery.get(batch.taskId) as {
          agent_id: string | null; agent_name: string | null;
          next_message_sequence: number; count: number;
        } | undefined;
        assert.ok(task, "History fixture requires an existing Task");
        assert.equal(task.count, 1, "Seed only a newly created Task");
        assert.equal(task.next_message_sequence, 2);
        assert.ok(task.agent_id !== null);
        return { batch, task };
      });
      const expectedTotal = total.count + plans.reduce((n, { batch }) => n + batch.count, 0);
      const insert = database.prepare(`
        INSERT INTO task_messages (
          id, task_id, sequence, role, agent_id, agent_name, content, created_at, acknowledged_at
        ) VALUES (?, ?, ?, 'assistant', ?, ?, ?, ?, NULL)
      `);
      const update = database.prepare("UPDATE tasks SET next_message_sequence = ?, updated_at = ? WHERE id = ?");
      const updateProject = database.prepare(`
        UPDATE task_projects SET updated_at = ?
        WHERE id = (SELECT project_id FROM tasks WHERE id = ?)
      `);
      for (const { batch, task } of plans) {
        let createdAt = "";
        for (let index = 0; index < batch.count; index += 1) {
          createdAt = new Date().toISOString();
          insert.run(randomUUID(), batch.taskId, task.next_message_sequence + index,
            task.agent_id, task.agent_name, `Task ${batch.taskNumber} message ${index + 1}`, createdAt);
        }
        update.run(task.next_message_sequence + batch.count, createdAt, batch.taskId);
        updateProject.run(createdAt, batch.taskId);
      }
      const storedTotal = database.prepare("SELECT COUNT(*) AS count FROM task_messages")
        .get() as { count: number };
      assert.equal(storedTotal.count, expectedTotal);
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  } finally {
    database.close();
  }
}
