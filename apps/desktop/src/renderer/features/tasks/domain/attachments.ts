import type {
  DesktopTaskAttachmentCapabilities, DesktopTaskAttachmentInspection, DesktopTaskAttachmentReference,
} from "../../../../shared.js";
import type { TaskMessageApi } from "./types.js";

export const MAX_TASK_ATTACHMENTS = 8;
export type TaskAttachmentProblem = "unsupported" | "invalid" | "limit" | "unavailable" | "prepare-failed" | "empty";

export class TaskAttachmentError extends Error {
  constructor(readonly problem: TaskAttachmentProblem) {
    super("Task attachment operation failed: " + problem);
    this.name = "TaskAttachmentError";
  }
}

function text(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= limit && !value.includes("\0");
}

/** References are display snapshots. Only the host can resolve their opaque identities to files. */
export function taskAttachmentReferences(taskId: string, value: unknown): readonly DesktopTaskAttachmentReference[] {
  if (value === undefined) return Object.freeze([]);
  if (!Array.isArray(value) || value.length > MAX_TASK_ATTACHMENTS) throw new TaskAttachmentError("invalid");
  const ids = new Set<string>();
  const result: DesktopTaskAttachmentReference[] = [];
  for (const item of value) {
    if (item === null || typeof item !== "object" ||
        !text(item.id, 200) || ids.has(item.id) || item.taskId !== taskId ||
        !text(item.name, 1024) || !text(item.path, 32768) ||
        (item.source !== "file" && item.source !== "clipboard-image") ||
        (item.scope !== "workspace" && item.scope !== "single-file") ||
        (item.mediaType !== null && !text(item.mediaType, 200)) ||
        !Number.isSafeInteger(item.sizeBytes) || item.sizeBytes < 0 ||
        !text(item.modifiedAt, 100) || !Number.isFinite(Date.parse(item.modifiedAt))) {
      throw new TaskAttachmentError("invalid");
    }
    ids.add(item.id);
    result.push(Object.freeze({ id: item.id, taskId, name: item.name, path: item.path, source: item.source,
      scope: item.scope, mediaType: item.mediaType, sizeBytes: item.sizeBytes, modifiedAt: item.modifiedAt }));
  }
  return Object.freeze(result);
}

export function sameAttachmentIds(a: readonly DesktopTaskAttachmentReference[], b: readonly DesktopTaskAttachmentReference[]): boolean {
  return a.length === b.length && a.every((reference, index) => reference.id === b[index]?.id);
}

function sameReference(a: DesktopTaskAttachmentReference, b: DesktopTaskAttachmentReference): boolean {
  return a.id === b.id && a.taskId === b.taskId && a.name === b.name && a.path === b.path && a.source === b.source &&
    a.scope === b.scope && a.mediaType === b.mediaType && a.sizeBytes === b.sizeBytes && a.modifiedAt === b.modifiedAt;
}

export async function taskAttachmentCapabilities(api: TaskMessageApi): Promise<DesktopTaskAttachmentCapabilities> {
  if (api.getTaskAttachmentCapabilities === undefined || api.inspectTaskAttachments === undefined ||
      api.sendTaskUserMessageWithAttachments === undefined) throw new TaskAttachmentError("unsupported");
  let caps: DesktopTaskAttachmentCapabilities;
  try { caps = await api.getTaskAttachmentCapabilities(); } catch { throw new TaskAttachmentError("unsupported"); }
  if (caps?.schemaVersion !== "scr.task-attachments/v1" || !Number.isSafeInteger(caps.maxAttachments) ||
      caps.maxAttachments < 1 || caps.maxAttachments > MAX_TASK_ATTACHMENTS ||
      !Number.isSafeInteger(caps.maxClipboardImageBytes) || caps.maxClipboardImageBytes < 1) {
    throw new TaskAttachmentError("unsupported");
  }
  return caps;
}

export async function prepareTaskAttachments(
  taskId: string, mode: "choose" | "paste", api: TaskMessageApi, existing: readonly DesktopTaskAttachmentReference[],
): Promise<readonly DesktopTaskAttachmentReference[]> {
  const caps = await taskAttachmentCapabilities(api);
  const operation = mode === "choose" ? api.chooseTaskAttachments : api.pasteTaskAttachments;
  if (operation === undefined) throw new TaskAttachmentError("unsupported");
  const batch = await operation(taskId);
  if (batch === null || !["files", "clipboard-image", "empty"].includes(batch.kind)) throw new TaskAttachmentError("invalid");
  const incoming = taskAttachmentReferences(taskId, batch.attachments);
  if (batch.kind === "empty") {
    if (incoming.length !== 0) throw new TaskAttachmentError("invalid");
    return existing;
  }
  if (incoming.length === 0 || incoming.some(ref => ref.source !== (batch.kind === "files" ? "file" : "clipboard-image"))) {
    throw new TaskAttachmentError("invalid");
  }
  const ids = new Set(existing.map(ref => ref.id));
  const combined = [...existing, ...incoming.filter(ref => !ids.has(ref.id))];
  if (combined.length > caps.maxAttachments) throw new TaskAttachmentError("limit");
  return taskAttachmentReferences(taskId, combined);
}

export async function inspectTaskAttachmentReferences(
  taskId: string, references: readonly DesktopTaskAttachmentReference[], api: TaskMessageApi, conversationTaskId = taskId,
): Promise<readonly DesktopTaskAttachmentInspection[]> {
  const caps = await taskAttachmentCapabilities(api);
  if (references.length > caps.maxAttachments) throw new TaskAttachmentError("limit");
  const inspected = await (conversationTaskId === taskId ? api.inspectTaskAttachments!(taskId, references.map(ref => ref.id))
    : api.inspectTaskAttachments!(conversationTaskId, references.map(ref => ref.id), taskId));
  if (!Array.isArray(inspected) || inspected.length !== references.length) throw new TaskAttachmentError("invalid");
  const ids = new Set<string>();
  const result: DesktopTaskAttachmentInspection[] = [];
  for (const item of inspected) {
    const ref = taskAttachmentReferences(taskId, [item?.reference])[0]!;
    const original = references.find(candidate => candidate.id === ref.id);
    if (ids.has(ref.id) || original === undefined || !sameReference(ref, original) ||
        !["available", "missing", "changed", "denied"].includes(item.state)) throw new TaskAttachmentError("invalid");
    ids.add(ref.id);
    result.push(Object.freeze({ reference: ref, state: item.state }));
  }
  return Object.freeze(result);
}

export function attachmentProblem(error: unknown): TaskAttachmentProblem {
  return error instanceof TaskAttachmentError ? error.problem : "prepare-failed";
}
