import { randomUUID } from "node:crypto";
import { link, mkdir, open, readdir, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { TaskRegistry } from "../../packages/control-plane/src/task-registry.js";
import { presentScreenshotResult } from "../../apps/gateway/src/mcp-tool-result.js";
import { fixture } from "./task-registry-fixture.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
async function setup() {
  const f = await fixture();
  const task = f.registry.createTask({ title: "Review local references", status: "running", agentId: "attachment-agent" }, "chatgpt-web", f.workspace);
  return { ...f, task, store: f.registry.attachmentStore() };
}
describe("local task file references", () => {
  it("keeps a large original file as a path reference without making a copy", async () => {
    const f = await setup(), path = join(f.workspace, "large.log");
    const file = await open(path, "wx"); await file.truncate(512 * 1024 * 1024); await file.close();
    const before = await readdir(f.workspace);
    const [ref] = await f.store.prepare(f.task.id, [path]);
    expect(ref).toMatchObject({ path, sizeBytes: 512 * 1024 * 1024, scope: "workspace", source: "file" });
    expect(await readdir(f.workspace)).toEqual(before);
    await expect(f.store.readText(f.task.id, ref!.id, "chatgpt-web")).rejects.toMatchObject({ code: "ATTACHMENT_ACCESS_DENIED" });
  });

  it("atomically saves an attachment-only message and carries the same reference through history, inbox and restart", async () => {
    const f = await setup(), path = join(f.workspace, "notes.txt"); await writeFile(path, "review 中文");
    const [ref] = await f.store.prepare(f.task.id, [path]);
    const input = { taskId: f.task.id, content: "", attachmentIds: [ref!.id], requestId: randomUUID() };
    const receipt = await f.registry.addUserMessageWithAttachments(input);
    const saved = receipt.messages.find(message => message.requestId === input.requestId)!;
    expect(saved.content).toBe(""); expect(saved.attachments).toEqual([ref]);
    expect(f.registry.listMessages({ taskId: f.task.id }).find(message => message.id === saved.id)?.attachments).toEqual([ref]);
    expect(f.registry.inboxForPrincipal("chatgpt-web").entries.flatMap(entry => entry.pendingUserMessages).find(message => message.id === saved.id)?.attachments).toEqual([ref]);
    f.registry.close();
    const reopened = new TaskRegistry({ databasePath: f.databasePath });
    try {
      expect(reopened.detail(f.task.id).messages.find(message => message.id === saved.id)?.attachments).toEqual([ref]);
      expect((await reopened.attachmentStore().readText(f.task.id, ref!.id, "chatgpt-web")).content).toBe("review 中文");
    } finally { reopened.close(); }
  });

  it("distinguishes equal text with different attachments and deduplicates only the exact send request", async () => {
    const f = await setup();
    const files = [join(f.workspace, "a.txt"), join(f.workspace, "b.txt")];
    await writeFile(files[0]!, "a"); await writeFile(files[1]!, "b");
    const refs = await f.store.prepare(f.task.id, files);
    const first = { taskId: f.task.id, content: "same text", attachmentIds: [refs[0]!.id], requestId: randomUUID() };
    await f.registry.addUserMessageWithAttachments(first);
    await f.registry.addUserMessageWithAttachments(first);
    await f.registry.addUserMessageWithAttachments({ ...first, attachmentIds: [refs[1]!.id], requestId: randomUUID() });
    const messages = f.registry.listMessages({ taskId: f.task.id }).filter(message => message.role === "user");
    expect(messages).toHaveLength(2);
    expect(messages.map(message => message.attachments?.[0]?.id)).toEqual(refs.map(ref => ref.id));
    await expect(f.registry.addUserMessageWithAttachments({ ...first, attachmentIds: [refs[1]!.id] })).rejects.toMatchObject({ code: "TASK_MESSAGE_REPLAY_MISMATCH" });
  });

  it("keeps a replay tombstone after message retention instead of sending the same request again", async () => {
    const f = await setup(), path = join(f.workspace, "a.txt"); await writeFile(path, "a");
    const [ref] = await f.store.prepare(f.task.id, [path]);
    const input = { taskId: f.task.id, content: "", attachmentIds: [ref!.id], requestId: randomUUID() };
    await f.registry.addUserMessageWithAttachments(input);
    const db = new DatabaseSync(f.databasePath);
    try { db.exec("PRAGMA foreign_keys = ON"); db.prepare("DELETE FROM task_messages WHERE task_id = ? AND request_id = ?").run(f.task.id, input.requestId); }
    finally { db.close(); }
    await expect(f.registry.addUserMessageWithAttachments(input)).rejects.toMatchObject({ code: "TASK_MESSAGE_RECEIPT_EXPIRED" });
    expect(f.registry.listMessages({ taskId: f.task.id }).filter(message => message.role === "user")).toHaveLength(0);
  });

  it("rejects cross-task, wrong-principal and unpublished reference reads without granting a parent directory", async () => {
    const f = await setup(), path = join(f.root, "external.txt"); await writeFile(path, "external consent");
    const [ref] = await f.store.prepare(f.task.id, [path]);
    expect(ref?.scope).toBe("single-file");
    const other = f.registry.createTask({ title: "Other task", agentId: "other" }, "chatgpt-web", f.workspace);
    await expect(f.registry.addUserMessageWithAttachments({ taskId: other.id, content: "", attachmentIds: [ref!.id], requestId: randomUUID() }))
      .rejects.toMatchObject({ code: "ATTACHMENT_NOT_FOUND" });
    await f.registry.addUserMessageWithAttachments({ taskId: f.task.id, content: "", attachmentIds: [ref!.id], requestId: randomUUID() });
    await expect(f.store.readText(f.task.id, ref!.id, "other-principal")).rejects.toMatchObject({ code: "ATTACHMENT_ACCESS_DENIED" });
    expect((await f.store.readText(f.task.id, ref!.id, "chatgpt-web")).content).toBe("external consent");
    await expect(f.store.readText(other.id, ref!.id, "chatgpt-web")).rejects.toMatchObject({ code: "ATTACHMENT_NOT_FOUND" });
  });

  it("reports moved or deleted files and rejects changed files before sending or disclosing content", async () => {
    const f = await setup(), path = join(f.workspace, "mutable.txt"); await writeFile(path, "original");
    const [ref] = await f.store.prepare(f.task.id, [path]);
    const input = { taskId: f.task.id, content: "read", attachmentIds: [ref!.id], requestId: randomUUID() };
    await f.registry.addUserMessageWithAttachments(input);
    await writeFile(path, "modified bytes");
    expect((await f.store.inspect(f.task.id, [ref!.id]))[0]?.state).toBe("changed");
    await expect(f.store.readText(f.task.id, ref!.id, "chatgpt-web")).rejects.toMatchObject({ code: "ATTACHMENT_CHANGED" });
    await expect(f.registry.addUserMessageWithAttachments({ ...input, requestId: randomUUID() })).rejects.toMatchObject({ code: "ATTACHMENT_UNAVAILABLE" });
    await expect(f.registry.addUserMessageWithAttachments(input)).resolves.toBeDefined();
    await rename(path, path + ".moved");
    expect((await f.store.inspect(f.task.id, [ref!.id]))[0]?.state).toBe("missing");
    await writeFile(path, "original");
    expect((await f.store.inspect(f.task.id, [ref!.id]))[0]?.state).toBe("changed");
    await rm(path);
    expect((await f.store.inspect(f.task.id, [ref!.id]))[0]?.state).toBe("missing");
  });

  it("rejects hardlinks and junction traversal even when selected from the local picker", async () => {
    const f = await setup(), original = join(f.workspace, "original.txt"), alias = join(f.workspace, "alias.txt");
    await writeFile(original, "not a grant to its aliases"); await link(original, alias);
    await expect(f.store.prepare(f.task.id, [alias])).rejects.toMatchObject({ code: "ATTACHMENT_PATH_DENIED" });
    const outside = join(f.root, "outside"); await mkdir(outside); await writeFile(join(outside, "file.txt"), "outside");
    const junction = join(f.workspace, "linked"); await symlink(outside, junction, "junction");
    await expect(f.store.prepare(f.task.id, [join(junction, "file.txt")])).rejects.toMatchObject({ code: "ATTACHMENT_PATH_DENIED" });
  });


  it("enforces the task reference limit after concurrent metadata preparation", async () => {
    const f = await setup(), path = join(f.workspace, "bounded.txt"); await writeFile(path, "metadata only");
    const batch = Array.from({ length: 8 }, () => path);
    for (let i = 0; i < 31; i += 1) await f.store.prepare(f.task.id, batch);
    const results = await Promise.allSettled([f.store.prepare(f.task.id, batch), f.store.prepare(f.task.id, batch)]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find(result => result.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: "ATTACHMENT_LIMIT" });
    const db = new DatabaseSync(f.databasePath);
    try {
      expect(db.prepare("SELECT COUNT(*) AS count FROM task_attachment_refs WHERE task_id = ?").get(f.task.id))
        .toMatchObject({ count: 256 });
    } finally { db.close(); }
  });

  it("rejects equal-length edits even when the original modification time is restored", async () => {
    const f = await setup(), path = join(f.workspace, "restored-mtime.txt");
    await writeFile(path, "original");
    await utimes(path, 1_700_000_000, 1_700_000_000);
    const before = await stat(path, { bigint: true });
    const [ref] = await f.store.prepare(f.task.id, [path]);
    await f.registry.addUserMessageWithAttachments({ taskId: f.task.id, content: "read", attachmentIds: [ref!.id], requestId: randomUUID() });
    await writeFile(path, "modified");
    await utimes(path, 1_700_000_000, 1_700_000_000);
    const after = await stat(path, { bigint: true });
    expect(after.ino).toBe(before.ino); expect(after.size).toBe(before.size);
    expect(after.birthtimeNs).toBe(before.birthtimeNs); expect(after.mtimeNs).toBe(before.mtimeNs);
    expect(after.ctimeNs).not.toBe(before.ctimeNs);
    expect((await f.store.inspect(f.task.id, [ref!.id]))[0]?.state).toBe("changed");
    await expect(f.store.readText(f.task.id, ref!.id, "chatgpt-web")).rejects.toMatchObject({ code: "ATTACHMENT_CHANGED" });
  });

  it("emits a real MCP image block and removes base64 from textual metadata", async () => {
    const f = await setup(), path = join(f.workspace, "saved-screenshot.png"); await writeFile(path, PNG);
    const [ref] = await f.store.prepare(f.task.id, [path], "clipboard-image");
    await f.registry.addUserMessageWithAttachments({ taskId: f.task.id, content: "", attachmentIds: [ref!.id], requestId: randomUUID() });
    const result = await f.store.readImage(f.task.id, ref!.id, "chatgpt-web");
    const presented = presentScreenshotResult("tasks.attachments.read_image", result);
    expect(presented.images).toEqual([{ type: "image", mimeType: "image/png", data: PNG.toString("base64") }]);
    expect(presented.result).toMatchObject({ attachment: { id: ref!.id, source: "clipboard-image" }, bytes: PNG.length });
    expect(JSON.stringify(presented.result)).not.toContain("imageBase64");
    expect(JSON.stringify(presented.result)).not.toContain(PNG.toString("base64"));
  });

  it("reads UTF-8 in bounded chunks without losing a character at the boundary", async () => {
    const f = await setup(), path = join(f.workspace, "utf8.txt"); await writeFile(path, "中文abc");
    const [ref] = await f.store.prepare(f.task.id, [path]);
    await f.registry.addUserMessageWithAttachments({ taskId: f.task.id, content: "", attachmentIds: [ref!.id], requestId: randomUUID() });
    const first = await f.store.readText(f.task.id, ref!.id, "chatgpt-web", 0, 5);
    expect(first.content).toBe("中"); expect(first.nextOffsetBytes).toBe(3);
    const second = await f.store.readText(f.task.id, ref!.id, "chatgpt-web", first.nextOffsetBytes!, 20);
    expect(first.content + second.content).toBe("中文abc"); expect(second.nextOffsetBytes).toBeNull();
  });

  it("migrates old text-only rows and preserves their receipt and literal text", async () => {
    const f = await setup(); f.registry.addUserMessage(f.task.id, "old literal message");
    f.registry.close();
    const db = new DatabaseSync(f.databasePath);
    db.exec("DROP INDEX idx_task_message_request; ALTER TABLE task_messages DROP COLUMN attachments_json; ALTER TABLE task_messages DROP COLUMN request_id;");
    db.close();
    const reopened = new TaskRegistry({ databasePath: f.databasePath });
    try {
      const old = reopened.detail(f.task.id).messages.find(message => message.role === "user");
      expect(old?.content).toBe("old literal message"); expect(old?.attachments).toBeUndefined(); expect(old?.requestId).toBeUndefined();
    } finally { reopened.close(); }
  });
});
