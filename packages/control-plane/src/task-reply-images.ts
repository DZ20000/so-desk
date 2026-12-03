import { isAbsolute, resolve } from "node:path";
import { RuntimeError } from "@sovereign/runtime-core";
import type { TaskReplyLeaf, TaskReplyBlock } from "@sovereign/control-plane-contract";
import { attachmentScope, snapshotAttachmentFile, readAttachmentBytes, imageMime } from "./task-attachment-files.js";
import type { TaskAttachmentStore } from "./task-attachment-store.js";
import type { TaskReplyInput } from "./task-reply.js";

/** Normalizes local Agent output into the same opaque attachment references used by the panel. */
export async function prepareReplyImages(store: TaskAttachmentStore, taskId: string, workspaceRoot: string, input: TaskReplyInput) {
  const prepared: string[] = [];
  const leaf = async (item: TaskReplyInput[number]): Promise<TaskReplyLeaf> => {
    if (item.type !== "image" || !("path" in item)) return item as TaskReplyLeaf;
    if (isAbsolute(item.path) || item.path.includes(":")) throw new RuntimeError("PATH_ESCAPE", "Reply image paths must be workspace-relative.", 403);
    const path = resolve(workspaceRoot, item.path);
    if (attachmentScope(workspaceRoot, path) !== "workspace") {
      throw new RuntimeError("PATH_ESCAPE", "Reply images must stay inside the authorized execution workspace.", 403);
    }
    const snapshot = await snapshotAttachmentFile(path);
    if (snapshot.sizeBytes > store.capabilities.maxClipboardImageBytes) throw new RuntimeError("ATTACHMENT_IMAGE_LIMIT", "Reply images are limited to 6 MiB.", 413);
    const header = await readAttachmentBytes(path, snapshot.identity, 0, Math.min(32, snapshot.sizeBytes));
    if (!imageMime(header.data)) throw new RuntimeError("ATTACHMENT_NOT_IMAGE", "Reply images must be PNG, JPEG or WebP.", 415);
    const [reference] = await store.prepare(taskId, [path], "file", workspaceRoot); prepared.push(reference!.id);
    return { type: "image", attachmentId: reference!.id, alt: item.alt };
  };
  try {
    const blocks: TaskReplyBlock[] = [];
    for (const block of input) {
      if (block.type === "tabs") {
        const tabs = [];
        for (const tab of block.tabs) { const items: TaskReplyLeaf[] = []; for (const item of tab.blocks) items.push(await leaf(item)); tabs.push({ ...tab, blocks: items }); }
        blocks.push({ ...block, tabs });
      } else blocks.push(block.type === "choices" ? block : await leaf(block));
    }
    return { blocks, prepared };
  } catch (error) { store.discardPrepared(prepared); throw error; }
}
