import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { TaskRegistry } from "../../packages/control-plane/src/task-registry.js";
import { TaskStatementCache } from "../../packages/control-plane/src/task-statement-cache.js";
import { appendTaskMessage } from "../../packages/control-plane/src/task-message-writer.js";
import { fixture } from "./task-registry-fixture.js";

const urlA = "codex://threads/01234567-89ab-cdef-0123-456789abcdef";
const urlB = "https://chatgpt.com/c/fedcba98-7654-3210-fedc-ba9876543210";
const note = (title: string, url: string) => `已核实用过这张任务的对话\n${title}\n${url}\nVerified source`;

it("migrates verified local-system notes on normal reopen without changing history or newer use", async () => {
  const { registry, workspace, databasePath } = await fixture();
  const owner = { agentId: "owner", agentName: "Owner" };
  const task = registry.createTask({ title: "Task", ...owner }, "principal", workspace, "agent", "session");
  const other = registry.createTask({ title: "Other" }, "principal", workspace);
  const database = new DatabaseSync(databasePath);
  const statements = new TaskStatementCache(database);
  const saved = (taskId: string, content: string, createdAt: string, role: "system" | "user" = "system", agentId: string | null = null) => appendTaskMessage(statements, {
    taskId, role, agentId, agentName: null, content, createdAt,
  });
  const a = saved(task.id, note("A", urlA), "2026-11-27T17:01:42.523Z");
  const b = saved(task.id, note("B", urlB), "2026-11-27T17:03:53.133Z");
  saved(other.id, "Unverified\nTitle\n" + urlA, a.createdAt);
  saved(other.id, note("Agent", urlA), a.createdAt, "system", "agent");
  saved(other.id, note("User", urlA), a.createdAt, "user");
  saved(other.id, note("Decorated", urlB + "?model=example"), a.createdAt);
  saved(other.id, note("Invalid", "https://example.org/"), a.createdAt);
  database.close();
  const before = registry.detail(task.id);
  registry.close();
  const reopened = new TaskRegistry({ databasePath });
  const expected = [
    { kind: "chatgpt", title: "B", url: urlB, lastUsedAt: b.createdAt },
    { kind: "codex", title: "A", url: urlA, lastUsedAt: a.createdAt },
  ];
  let live;
  try {
    expect(reopened.detail(task.id).relatedConversations).toEqual(expected);
    expect(reopened.detail(other.id).relatedConversations).toBeUndefined();
    expect(reopened.detail(task.id).messages).toEqual(before.messages);
    expect(reopened.detail(task.id).task).toEqual(before.task);
    reopened.heartbeat({ taskId: task.id, ...owner, relatedConversation: { kind: "codex", title: "Live A", url: urlA } }, "principal", "session");
    live = reopened.detail(task.id).relatedConversations;
  } finally { reopened.close(); }
  const replay = new TaskRegistry({ databasePath });
  try {
    expect(replay.detail(task.id).relatedConversations).toEqual(live);
    expect(replay.detail(task.id).messages).toEqual(before.messages);
  } finally { replay.close(); }
});

it("rolls back the entire startup backfill if persistence fails", async () => {
  const { registry, workspace, databasePath } = await fixture();
  const task = registry.createTask({ title: "Task" }, "principal", workspace);
  registry.close();
  const db = new DatabaseSync(databasePath), statements = new TaskStatementCache(db);
  for (const [title, url] of [["A", urlA], ["B", urlB]]) appendTaskMessage(statements, {
    taskId: task.id, role: "system", agentId: null, agentName: null, content: note(title!, url!), createdAt: "2026-11-27T17:01:42.523Z",
  });
  db.exec("CREATE TRIGGER reject_second_link BEFORE INSERT ON task_related_conversations_v1 WHEN NEW.title = 'B' BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END;");
  expect(() => new TaskRegistry({ databasePath })).toThrow("fixture write failure");
  expect(db.prepare("SELECT COUNT(*) AS count FROM task_related_conversations_v1").get()).toEqual({ count: 0 });
  db.exec("DROP TRIGGER reject_second_link;");
  db.close();
  const retry = new TaskRegistry({ databasePath });
  try { expect(retry.detail(task.id).relatedConversations).toHaveLength(2); }
  finally { retry.close(); }
});
