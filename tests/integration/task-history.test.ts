import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { initializeTaskHistory } from "../../packages/control-plane/src/task-history-migration.js";
import { TaskRegistry } from "../../packages/control-plane/src/task-registry.js";
import { fixture } from "./task-registry-fixture.js";
import { seedAssistantHistory } from "./task-history-seed-fixture.js";

describe("durable Task history", () => {
  it("retains history beyond the former per-Task and global limits, with complete pages and Chinese search", async () => {
    const f = await fixture();
    const tasks = Array.from({ length: 4 }, (_, index) => f.registry.createTask({
      title: "History " + index, agentId: "history-" + index, agentName: "History Agent",
    }, "history-owner", f.workspace));
    seedAssistantHistory(f.databasePath, tasks.map((task, index) => ({
      taskId: task.id, taskNumber: index + 1, count: 650,
    })));
    const db = new DatabaseSync(f.databasePath);
    try {
      db.prepare("UPDATE task_messages SET content = ? WHERE task_id = ? AND sequence = 2")
        .run("昨天遇到 GPU 功耗异常，需要保留完整排查记录。", tasks[0]!.id);
    } finally { db.close(); }

    // A normal append must not evict older messages from this or another Task.
    f.registry.addUserMessage(tasks[0]!.id, "新的排查进展");
    expect(f.registry.requiredTask(tasks[0]!.id).messageCount).toBe(652);
    expect(f.registry.requiredTask(tasks[1]!.id).messageCount).toBe(651);
    expect(f.registry.detail(tasks[0]!.id, 50).messagesTruncated).toBe(true);
    const seen: number[] = [];
    let before: number | undefined;
    for (let pageNumber = 0; pageNumber < 20; pageNumber += 1) {
      const page = f.registry.detail(tasks[0]!.id, 73, before);
      seen.push(...page.messages.map(message => message.sequence));
      // Truncated describes the complete history, not whether this page has an older page.
      if (page.oldestMessageSequence === null || page.oldestMessageSequence === 1) break;
      before = page.oldestMessageSequence;
    }
    expect(new Set(seen).size).toBe(652);
    expect(seen.slice().sort((a, b) => a - b)).toEqual(Array.from({ length: 652 }, (_, i) => i + 1));
    const matches = f.registry.queryForPrincipal("history-owner", { query: "GPU 功耗异常" });
    expect(matches.projects.flatMap(project => project.tasks.map(task => task.id))).toEqual([tasks[0]!.id]);

    f.registry.close();
    const reopened = new TaskRegistry({ databasePath: f.databasePath });
    try {
      expect(reopened.requiredTask(tasks[0]!.id).messageCount).toBe(652);
      expect(reopened.queryForPrincipal("history-owner", { query: "GPU 功耗异常" }).totalTaskCount).toBe(1);
    } finally { reopened.close(); }
  });

  it("accepts unread user history beyond the former per-Task cap", async () => {
    const f = await fixture();
    const task = f.registry.createTask({ title: "Unread history" }, "history-owner", f.workspace);
    for (let i = 0; i < 501; i += 1) f.registry.addUserMessage(task.id, "待处理消息 " + (i + 1));
    expect(f.registry.requiredTask(task.id).unreadUserMessageCount).toBe(501);
    expect(f.registry.requiredTask(task.id).messageCount).toBe(502);
    expect(f.registry.detail(task.id, 500).messagesTruncated).toBe(true);
  }, 30_000);

  it("removes only obsolete derived retention state and keeps the rollback preservation marker", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`
        CREATE TABLE task_messages(id TEXT PRIMARY KEY, content TEXT NOT NULL);
        INSERT INTO task_messages VALUES ('original', '真实历史内容');
        CREATE TABLE task_message_retention_counts_v1(task_id TEXT, message_count INTEGER);
        CREATE TABLE task_message_retention_totals_v1(key TEXT, message_count INTEGER);
        CREATE TABLE task_message_retention_policy_v1(
          id INTEGER PRIMARY KEY CHECK(id = 1),
          preserve_history INTEGER NOT NULL CHECK(preserve_history IN (0, 1))
        ) STRICT;
        INSERT INTO task_message_retention_policy_v1 VALUES(1, 0);
        CREATE TRIGGER task_message_retention_insert_v1 AFTER INSERT ON task_messages BEGIN SELECT 1; END;
        CREATE TRIGGER task_message_retention_delete_v1 AFTER DELETE ON task_messages BEGIN SELECT 1; END;
        CREATE INDEX idx_task_messages_retention_order ON task_messages(id);
      `);
      initializeTaskHistory(db);
      initializeTaskHistory(db);
      expect(db.prepare("SELECT * FROM task_messages").all()).toEqual([{ id: "original", content: "真实历史内容" }]);
      expect(db.prepare("SELECT preserve_history FROM task_message_retention_policy_v1 WHERE id=1").get())
        .toMatchObject({ preserve_history: 1 });
      expect(db.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'task_message_retention_%'").all())
        .toEqual([{ name: "task_message_retention_policy_v1" }]);
    } finally { db.close(); }
  });
});
