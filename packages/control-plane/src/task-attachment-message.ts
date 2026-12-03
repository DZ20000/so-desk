import type { DesktopTaskAttachmentReference } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";

export function messageAttachmentReferences(json: string | undefined, taskId: string): readonly DesktopTaskAttachmentReference[] {
  const value: unknown = JSON.parse(json ?? "[]");
  if (!Array.isArray(value) || value.length > 8 || value.some(item => {
    if (typeof item !== "object" || item === null) return true;
    const ref = item as Partial<DesktopTaskAttachmentReference>;
    return typeof ref.id !== "string" || !/^[0-9a-f-]{36}$/iu.test(ref.id) || ref.taskId !== taskId
      || typeof ref.name !== "string" || ref.name.length > 512 || typeof ref.path !== "string" || ref.path.length > 4_096
      || (ref.source !== "file" && ref.source !== "clipboard-image")
      || (ref.scope !== "workspace" && ref.scope !== "single-file")
      || (ref.mediaType !== null && typeof ref.mediaType !== "string")
      || !Number.isSafeInteger(ref.sizeBytes) || ref.sizeBytes! < 0
      || typeof ref.modifiedAt !== "string" || !Number.isFinite(Date.parse(ref.modifiedAt));
  }) || new Set(value.map(item => (item as DesktopTaskAttachmentReference).id)).size !== value.length) {
    throw new RuntimeError("TASK_MESSAGE_INVALID", "A stored task attachment record is invalid.", 500);
  }
  return value as readonly DesktopTaskAttachmentReference[];
}
