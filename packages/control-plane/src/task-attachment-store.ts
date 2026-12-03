import { createHash, randomUUID } from "node:crypto";
import { basename, extname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type {
  DesktopTaskAttachmentCapabilities, DesktopTaskAttachmentInspection, DesktopTaskAttachmentReference,
  DesktopTaskSummary,
} from "@sovereign/control-plane-contract";
import {
  attachmentError, attachmentInspectionState, attachmentScope, imageMime, readAttachmentBytes,
  sameAttachmentFile, snapshotAttachmentFile, type AttachmentFileIdentity,
} from "./task-attachment-files.js";

export const TASK_ATTACHMENT_CAPABILITIES: DesktopTaskAttachmentCapabilities = Object.freeze({
  schemaVersion: "scr.task-attachments/v1", maxAttachments: 8, maxClipboardImageBytes: 6 * 1024 * 1024,
});
interface ReferenceRow { readonly id: string; readonly task_id: string; readonly principal_id: string;
  readonly reference_json: string; readonly identity_json: string }
export class TaskAttachmentStore {
  readonly capabilities = TASK_ATTACHMENT_CAPABILITIES;
  constructor(
    readonly database: DatabaseSync,
    readonly task: (taskId: string) => DesktopTaskSummary,
  ) {
    database.exec([
      "CREATE TABLE IF NOT EXISTS task_attachment_refs (",
      "id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,",
      "principal_id TEXT NOT NULL, reference_json TEXT NOT NULL, identity_json TEXT NOT NULL,",
      "created_at TEXT NOT NULL) STRICT;",
      "CREATE TABLE IF NOT EXISTS task_message_attachments (",
      "message_id TEXT NOT NULL REFERENCES task_messages(id) ON DELETE CASCADE,",
      "reference_id TEXT NOT NULL REFERENCES task_attachment_refs(id) ON DELETE CASCADE,",
      "position INTEGER NOT NULL,",
      "PRIMARY KEY(message_id, reference_id), UNIQUE(message_id, position)) STRICT;",
      "CREATE INDEX IF NOT EXISTS idx_task_attachment_task ON task_attachment_refs(task_id);",
      "CREATE TABLE IF NOT EXISTS task_message_requests (task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, request_id TEXT NOT NULL, payload_sha256 TEXT NOT NULL, message_id TEXT NOT NULL, PRIMARY KEY(task_id, request_id)) STRICT;",
    ].join("\n"));
  }

  async prepare(taskId: string, paths: readonly string[], source: "file" | "clipboard-image" = "file", authorizedWorkspaceRoot?: string): Promise<readonly DesktopTaskAttachmentReference[]> {
    const task = this.task(taskId);
    const principalId = task.agent.principalId;
    if (principalId === null) throw attachmentError("ATTACHMENT_OWNER_REQUIRED", "Assign this task to a connected Agent before sharing files.");
    if (!Array.isArray(paths) || paths.length < 1 || paths.length > TASK_ATTACHMENT_CAPABILITIES.maxAttachments) {
      throw attachmentError("ATTACHMENT_LIMIT", "Choose between one and eight files.", 400);
    }
    const count = this.database.prepare("SELECT COUNT(*) AS count FROM task_attachment_refs WHERE task_id = ?").get(taskId) as { count: number };
    if (count.count + paths.length > 256) throw attachmentError("ATTACHMENT_LIMIT", "This task has reached its file reference limit.", 409);
    const prepared = [];
    for (const path of paths) {
      const snapshot = await snapshotAttachmentFile(path);
      if (source === "clipboard-image") {
        if (snapshot.sizeBytes > TASK_ATTACHMENT_CAPABILITIES.maxClipboardImageBytes) {
          throw attachmentError("ATTACHMENT_IMAGE_LIMIT", "Clipboard images are limited to 6 MiB.", 413);
        }
        const header = await readAttachmentBytes(snapshot.path, snapshot.identity, 0, Math.min(33, snapshot.sizeBytes));
        const width = header.data.length >= 24 ? header.data.readUInt32BE(16) : 0;
        const height = header.data.length >= 24 ? header.data.readUInt32BE(20) : 0;
        if (imageMime(header.data) !== "image/png" || !width || !height || width > 8192 || height > 8192 || width * height > 16_777_216) {
          throw attachmentError("ATTACHMENT_IMAGE_INVALID", "The saved clipboard image is not a supported PNG.", 400);
        }
      }
      const reference: DesktopTaskAttachmentReference = {
        id: randomUUID(), taskId, name: basename(snapshot.path), path: snapshot.path, source,
        scope: attachmentScope(authorizedWorkspaceRoot ?? task.projectRoot, snapshot.path),
        mediaType: mimeFromName(snapshot.path), sizeBytes: snapshot.sizeBytes, modifiedAt: snapshot.modifiedAt,
      };
      prepared.push({ reference, identity: snapshot.identity });
    }
    this.database.exec("BEGIN IMMEDIATE;");
    try {
      const committedCount = this.database.prepare("SELECT COUNT(*) AS count FROM task_attachment_refs WHERE task_id = ?").get(taskId) as { count: number };
      if (committedCount.count + prepared.length > 256) {
        throw attachmentError("ATTACHMENT_LIMIT", "This task has reached its file reference limit.", 409);
      }
      if (this.task(taskId).agent.principalId !== principalId) {
        throw attachmentError("ATTACHMENT_OWNER_CHANGED", "The task owner changed. Select the files again.");
      }
      const insert = this.database.prepare(
        "INSERT INTO task_attachment_refs(id, task_id, principal_id, reference_json, identity_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      );
      for (const item of prepared) insert.run(item.reference.id, taskId, principalId,
        JSON.stringify(item.reference), JSON.stringify(item.identity), new Date().toISOString());
      this.database.exec("COMMIT;");
    } catch (error) { this.database.exec("ROLLBACK;"); throw error; }
    return prepared.map(item => item.reference);
  }

  existingRequest(taskId: string, requestId: string, content: string, ids: readonly string[]): string | null {
    const row = this.database.prepare("SELECT payload_sha256, message_id FROM task_message_requests WHERE task_id = ? AND request_id = ?")
      .get(taskId, requestId) as { payload_sha256: string; message_id: string } | undefined;
    if (!row) return null;
    if (row.payload_sha256 !== this.payloadHash(content, ids)) {
      throw attachmentError("TASK_MESSAGE_REPLAY_MISMATCH", "This send request identity was already used for different text or attachments.");
    }
    return row.message_id;
  }
  recordRequest(taskId: string, requestId: string, content: string, ids: readonly string[], messageId: string): void {
    const count = this.database.prepare("SELECT COUNT(*) AS count FROM task_message_requests WHERE task_id = ?").get(taskId) as { count: number };
    if (count.count >= 10_000) throw attachmentError("TASK_MESSAGE_REQUEST_LIMIT", "This task has reached its durable send-request limit.");
    this.database.prepare("INSERT INTO task_message_requests(task_id, request_id, payload_sha256, message_id) VALUES (?, ?, ?, ?)")
      .run(taskId, requestId, this.payloadHash(content, ids), messageId);
  }
  private payloadHash(content: string, ids: readonly string[]): string {
    return createHash("sha256").update(JSON.stringify({ content, attachmentIds: ids })).digest("hex");
  }

  async inspect(taskId: string, ids: readonly string[]): Promise<readonly DesktopTaskAttachmentInspection[]> {
    validateIds(ids);
    const task = this.task(taskId);
    const results: DesktopTaskAttachmentInspection[] = [];
    for (const id of ids) {
      const row = this.row(taskId, id);
      const reference = JSON.parse(row.reference_json) as DesktopTaskAttachmentReference;
      let state: DesktopTaskAttachmentInspection["state"] = "available";
      if (task.agent.principalId !== row.principal_id) state = "denied";
      else {
        try {
          const current = await snapshotAttachmentFile(reference.path);
          if (!sameAttachmentFile(current.identity, JSON.parse(row.identity_json) as AttachmentFileIdentity)) state = "changed";
        } catch (error) { state = attachmentInspectionState(error); }
      }
      results.push({ reference, state });
    }
    return results;
  }

  async forMessage(taskId: string, ids: readonly string[]): Promise<readonly DesktopTaskAttachmentReference[]> {
    const inspections = await this.inspect(taskId, ids);
    const unavailable = inspections.find(item => item.state !== "available");
    if (unavailable) throw attachmentError("ATTACHMENT_UNAVAILABLE",
      "The file reference is " + unavailable.state + ": " + unavailable.reference.name + ". Select it again before sending.");
    return inspections.map(item => item.reference);
  }

  /** Called within the message transaction. Draft references never authorize remote reads. */
  publish(messageId: string, taskId: string, ids: readonly string[]): void {
    const principalId = this.task(taskId).agent.principalId;
    const insert = this.database.prepare("INSERT INTO task_message_attachments(message_id, reference_id, position) VALUES (?, ?, ?)");
    ids.forEach((id, index) => {
      if (this.row(taskId, id).principal_id !== principalId) {
        throw attachmentError("ATTACHMENT_OWNER_CHANGED", "The task owner changed before the message was saved.");
      }
      insert.run(messageId, id, index);
    });
  }

  discardPrepared(ids: readonly string[]): void {
    for (const id of ids) this.database.prepare("DELETE FROM task_attachment_refs WHERE id = ? AND NOT EXISTS (SELECT 1 FROM task_message_attachments WHERE reference_id = ?)").run(id, id);
  }

  replyReferences(taskId: string, ids: readonly string[], principalId: string, prepared: readonly string[]): readonly DesktopTaskAttachmentReference[] {
    validateIds(ids);
    return ids.map(id => {
      if (!prepared.includes(id)) return this.publishedReferences(taskId, [id], principalId)[0]!;
      const row = this.row(taskId, id), reference = JSON.parse(row.reference_json) as DesktopTaskAttachmentReference;
      if (row.principal_id !== principalId || this.task(taskId).agent.principalId !== principalId || reference.scope !== "workspace") {
        throw attachmentError("ATTACHMENT_ACCESS_DENIED", "Only this Agent's prepared workspace images may be published.", 403);
      }
      return reference;
    });
  }

  /** Reuses an existing published grant; never creates a grant or accepts a new path. */
  publishedReferences(taskId: string, ids: readonly string[], principalId: string): readonly DesktopTaskAttachmentReference[] {
    validateIds(ids);
    return ids.map(id => JSON.parse(this.publishedRow(taskId, id, principalId).reference_json) as DesktopTaskAttachmentReference);
  }

  async readText(taskId: string, id: string, principalId: string, offsetBytes = 0, maxBytes = 65_536) {
    const row = this.publishedRow(taskId, id, principalId);
    if (!Number.isSafeInteger(offsetBytes) || offsetBytes < 0 || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 1_048_576) {
      throw attachmentError("ATTACHMENT_RANGE", "Use a valid byte offset and a read limit of at most 1 MiB.", 400);
    }
    const reference = JSON.parse(row.reference_json) as DesktopTaskAttachmentReference;
    const read = await readAttachmentBytes(reference.path, JSON.parse(row.identity_json) as AttachmentFileIdentity, offsetBytes, maxBytes);
    let consumed = read.data.length;
    let content: string | undefined;
    for (let trim = 0; trim <= Math.min(3, read.data.length); trim += 1) {
      if (trim > 0 && offsetBytes + read.data.length >= read.sizeBytes) break;
      try { content = new TextDecoder("utf-8", { fatal: true }).decode(read.data.subarray(0, read.data.length - trim)); consumed = read.data.length - trim; break; }
      catch { /* Retry only a UTF-8 sequence cut at this bounded chunk's end. */ }
    }
    if (content === undefined || (consumed === 0 && read.data.length > 0) || content.includes("\0")) throw attachmentError("ATTACHMENT_NOT_TEXT", "This file range is not UTF-8 text. Use the image reader for PNG, JPEG or WebP.", 415);
    return { attachment: reference, offsetBytes, bytes: consumed, sizeBytes: read.sizeBytes,
      nextOffsetBytes: offsetBytes + consumed < read.sizeBytes ? offsetBytes + consumed : null, content };
  }

  async readImageChunk(taskId: string, id: string, principalId: string, offsetBytes = 0) {
    const row = this.publishedRow(taskId, id, principalId);
    const reference = JSON.parse(row.reference_json) as DesktopTaskAttachmentReference;
    if (reference.sizeBytes > this.capabilities.maxClipboardImageBytes) throw attachmentError("ATTACHMENT_IMAGE_LIMIT", "Image reads are limited to 6 MiB.", 413);
    if (!Number.isSafeInteger(offsetBytes) || offsetBytes < 0 || offsetBytes >= reference.sizeBytes) throw attachmentError("ATTACHMENT_RANGE", "Image offset is out of range.", 400);
    const identity = JSON.parse(row.identity_json) as AttachmentFileIdentity;
    const header = await readAttachmentBytes(reference.path, identity, 0, Math.min(32, reference.sizeBytes));
    const mimeType = imageMime(header.data);
    if (!mimeType) throw attachmentError("ATTACHMENT_NOT_IMAGE", "The referenced file is not PNG, JPEG or WebP.", 415);
    // 192 KiB is a multiple of three, so Base64 chunks concatenate without intermediate padding.
    const read = await readAttachmentBytes(reference.path, identity, offsetBytes, 192 * 1024);
    const next = offsetBytes + read.data.length;
    return { mimeType, imageBase64: read.data.toString("base64"), offsetBytes, sizeBytes: reference.sizeBytes, nextOffsetBytes: next < reference.sizeBytes ? next : null };
  }

  async readImage(taskId: string, id: string, principalId: string) {
    const row = this.publishedRow(taskId, id, principalId);
    const reference = JSON.parse(row.reference_json) as DesktopTaskAttachmentReference;
    if (reference.sizeBytes > TASK_ATTACHMENT_CAPABILITIES.maxClipboardImageBytes) {
      throw attachmentError("ATTACHMENT_IMAGE_LIMIT", "Image reads are limited to 6 MiB.", 413);
    }
    const read = await readAttachmentBytes(reference.path, JSON.parse(row.identity_json) as AttachmentFileIdentity, 0, reference.sizeBytes);
    const mimeType = imageMime(read.data);
    if (mimeType === null) throw attachmentError("ATTACHMENT_NOT_IMAGE", "The referenced file is not PNG, JPEG or WebP.", 415);
    return { attachment: reference, mimeType, bytes: read.data.length,
      sha256: createHash("sha256").update(read.data).digest("hex"), imageBase64: read.data.toString("base64") };
  }

  private row(taskId: string, id: string): ReferenceRow {
    const row = this.database.prepare("SELECT * FROM task_attachment_refs WHERE id = ? AND task_id = ?").get(id, taskId) as ReferenceRow | undefined;
    if (!row) throw attachmentError("ATTACHMENT_NOT_FOUND", "This task file reference is unavailable.", 404);
    return row;
  }
  private publishedRow(taskId: string, id: string, principalId: string): ReferenceRow {
    const task = this.task(taskId);
    const row = this.row(taskId, id);
    const sent = this.database.prepare("SELECT 1 FROM task_message_attachments WHERE reference_id = ? LIMIT 1").get(id);
    if (!sent || task.agent.principalId !== principalId || row.principal_id !== principalId) {
      throw attachmentError("ATTACHMENT_ACCESS_DENIED", "The file must be shared in this task with the current principal before it can be read.", 403);
    }
    return row;
  }
}
function validateIds(ids: readonly string[]): void {
  if (!Array.isArray(ids) || ids.length > TASK_ATTACHMENT_CAPABILITIES.maxAttachments
    || ids.some(id => typeof id !== "string" || !/^[0-9a-f-]{36}$/iu.test(id))
    || new Set(ids).size !== ids.length) throw attachmentError("ATTACHMENT_IDS_INVALID", "File references must be distinct IDs from this task.", 400);
}
function mimeFromName(path: string): string | null {
  const extension = extname(path).toLowerCase();
  return ({ ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
    ".txt": "text/plain", ".md": "text/markdown", ".json": "application/json", ".pdf": "application/pdf" } as Record<string, string>)[extension] ?? null;
}
