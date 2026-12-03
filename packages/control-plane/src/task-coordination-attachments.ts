import type { DatabaseSync } from "node:sqlite";
import type { DesktopTaskAttachmentReference } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";
import { attachmentScope } from "./task-attachment-files.js";
import { messageAttachmentReferences } from "./task-attachment-message.js";

const TABLE = "task_coordination_v2_attachments";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
export type CoordinationAttachmentResolver = (
  taskId: string, ids: readonly string[], principalId: string,
) => readonly DesktopTaskAttachmentReference[];

export function normalizeCoordinationAttachmentIds(value: unknown): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 8 || value.some(id => typeof id !== "string" || !UUID.test(id)) ||
      new Set(value).size !== value.length) {
    throw new RuntimeError("INVALID_INPUT", "Coordination attachments must be up to eight distinct published attachment IDs.", 400);
  }
  return [...value] as string[];
}

/** Snapshots belong to existing coordination messages; this table grants no file access. */
export function initializeCoordinationAttachments(database: DatabaseSync, messageTable: string): void {
  if (messageTable !== "task_coordination_v2_messages") throw new Error("Unexpected coordination message table");
  database.exec(
    "CREATE TABLE IF NOT EXISTS " + TABLE + " (" +
    "message_id TEXT NOT NULL REFERENCES " + messageTable + "(id) ON DELETE CASCADE," +
    "position INTEGER NOT NULL CHECK(position >= 0 AND position < 8)," +
    "attachment_id TEXT NOT NULL, reference_json TEXT NOT NULL," +
    "PRIMARY KEY(message_id, position), UNIQUE(message_id, attachment_id)) STRICT;",
  );
  const columns = database.prepare("PRAGMA table_info(" + TABLE + ")").all() as unknown as { name: string }[];
  if (columns.map(column => column.name).join(",") !== "message_id,position,attachment_id,reference_json") {
    throw new RuntimeError("INVALID_INPUT", "Stored coordination attachment schema is incompatible.", 500);
  }
}

export function resolveCoordinationAttachments(
  ids: readonly string[],
  sender: { readonly id: string; readonly principal_id: string | null; readonly project_root: string },
  recipient: { readonly principal_id: string | null; readonly project_root: string },
  principalId: string,
  resolveReferences: CoordinationAttachmentResolver | undefined,
): readonly DesktopTaskAttachmentReference[] {
  if (ids.length === 0) return [];
  if (sender.principal_id !== principalId || recipient.principal_id !== principalId || resolveReferences === undefined) {
    throw new RuntimeError("POLICY_DENIED",
      "Coordination attachments require an existing published file grant shared by the same principal; no new recipient grant is created.", 403);
  }
  const references = messageAttachmentReferences(JSON.stringify(resolveReferences(sender.id, ids, principalId)), sender.id);
  if (references.length !== ids.length || references.some((ref, index) =>
    ref.id !== ids[index] || ref.scope !== "workspace" ||
    attachmentScope(sender.project_root, ref.path) !== "workspace" ||
    attachmentScope(recipient.project_root, ref.path) !== "workspace")) {
    throw new RuntimeError("POLICY_DENIED",
      "Only published references inside both Tasks' authorized project roots may be coordinated. External single-file grants are not transferable.", 403);
  }
  return references;
}

export function persistCoordinationAttachments(database: DatabaseSync, messageId: string,
  references: readonly DesktopTaskAttachmentReference[]): void {
  if (references.length === 0) return;
  const insert = database.prepare("INSERT INTO " + TABLE +
    "(message_id, position, attachment_id, reference_json) VALUES (?, ?, ?, ?)");
  references.forEach((reference, index) => insert.run(messageId, index, reference.id, JSON.stringify(reference)));
}

export function coordinationAttachmentSnapshot(database: DatabaseSync, messageId: string, sourceTaskId: string):
  { readonly attachments?: readonly DesktopTaskAttachmentReference[] } {
  const rows = database.prepare("SELECT reference_json FROM " + TABLE + " WHERE message_id = ? ORDER BY position")
    .all(messageId) as unknown as { reference_json: string }[];
  if (rows.length === 0) return {};
  const references = messageAttachmentReferences("[" + rows.map(row => row.reference_json).join(",") + "]", sourceTaskId);
  if (references.some(reference => reference.scope !== "workspace")) {
    throw new RuntimeError("INVALID_INPUT", "Stored coordination attachments contain an unsupported scope.", 500);
  }
  return { attachments: references };
}
