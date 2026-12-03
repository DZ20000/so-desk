import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { TaskRegistry } from "../../packages/control-plane/src/task-registry.js";
import { initializeLegacyTaskRegistrySchema } from "./fixtures/task-organization-legacy-schema.js";
import { fixture } from "./task-registry-fixture.js";

describe("additive task organization schema migration", () => {
  it("migrates the previous real initializer and retains organization through a legacy schema reopen", async () => {
    const f = await fixture();
    f.registry.close();
    // A separate isolated database starts with the exact frozen pre-feature initializer.
    const path = f.root + "/legacy.sqlite", time = "2026-11-01T00:00:00.000Z";
    const legacy = new DatabaseSync(path);
    try {
      initializeLegacyTaskRegistrySchema(legacy);
      expect(legacy.prepare("PRAGMA table_info(tasks)").all().map(row => row.name)).not.toContain("archived_at");
      legacy.prepare("INSERT INTO task_projects (id,root,normalized_root,name,created_at,updated_at) VALUES (?,?,?,?,?,?)")
        .run("project", f.workspace, f.workspace.toLowerCase(), "Legacy project", time, time);
      for (const id of ["source", "target"]) {
        legacy.prepare("INSERT INTO tasks (id,project_id,title,category,status,source,summary,current_step,steps_json,agent_id,agent_name,principal_id,agent_ack_sequence,next_message_sequence,created_at,updated_at,completed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
          .run(id, "project", id, "development", "succeeded", "agent", "Retained report", "", "[]", "owner", "Owner", "principal", 2, 3, time, time, time);
        legacy.prepare("INSERT INTO task_messages (id,task_id,sequence,role,agent_id,agent_name,content,created_at,acknowledged_at) VALUES (?,?,?,?,?,?,?,?,?)")
          .run(id + "-message", id, 2, "user", null, null, "Retained acknowledged instruction", time, time);
      }
    } finally { legacy.close(); }

    const modern = new TaskRegistry({ databasePath: path });
    let sourceVersion = "";
    try {
      expect(modern.requiredTask("source")).toMatchObject({ archivedAt: null, mergedIntoTaskId: null, unreadUserMessageCount: 0 });
      const preview = modern.organizeTasks({ mode: "preview", operation: "link", projectId: "project",
        taskIds: ["source"], targetTaskId: "target" });
      modern.organizeTasks({ mode: "apply", operation: "link", projectId: "project",
        tasks: [preview.items[0]!.ref], target: preview.items[1]!.ref });
      sourceVersion = modern.requiredTask("source").updatedAt;
    } finally { modern.close(); }

    const oldLoader = new DatabaseSync(path);
    try {
      const before = oldLoader.prepare("PRAGMA schema_version").get();
      initializeLegacyTaskRegistrySchema(oldLoader);
      expect(oldLoader.prepare("PRAGMA schema_version").get()).toEqual(before);
      // Existing named-column reads and updates remain compatible; unknown organization columns survive.
      expect(oldLoader.prepare("SELECT id, status, agent_id, agent_ack_sequence, next_message_sequence FROM tasks ORDER BY id").all())
        .toEqual([
          expect.objectContaining({ id: "source", status: "succeeded", agent_id: "owner", agent_ack_sequence: 2, next_message_sequence: 3 }),
          expect.objectContaining({ id: "target", status: "succeeded", agent_id: "owner", agent_ack_sequence: 2, next_message_sequence: 3 }),
        ]);
      oldLoader.prepare("UPDATE tasks SET summary = ? WHERE id = ?").run("Legacy-compatible report edit", "target");
      expect(oldLoader.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(oldLoader.prepare("SELECT task_id, sequence, acknowledged_at FROM task_messages ORDER BY task_id").all())
        .toEqual([{ task_id: "source", sequence: 2, acknowledged_at: time }, { task_id: "target", sequence: 2, acknowledged_at: time }]);
    } finally { oldLoader.close(); }

    const reopened = new TaskRegistry({ databasePath: path });
    try {
      expect(reopened.requiredTask("source")).toMatchObject({ status: "succeeded", archivedAt: expect.any(String),
        mergedIntoTaskId: "target", updatedAt: sourceVersion, unreadUserMessageCount: 0 });
      expect(reopened.requiredTask("target").summary).toBe("Legacy-compatible report edit");
      expect(reopened.detail("source").messages).toHaveLength(1);
      expect(reopened.snapshot(0, 100, "archived").projects[0]?.tasks.map(task => task.id)).toEqual(["source"]);
      expect(reopened.snapshot(0, 100, "all").totalTaskCount).toBe(2);
    } finally { reopened.close(); }
  });
});
