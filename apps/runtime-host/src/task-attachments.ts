import type { ControlPlaneController } from "@sovereign/control-plane";
import type { DesktopTaskAttachmentBatch, NativeTaskAttachmentRequest } from "@sovereign/control-plane-contract";

type AttachmentShellMethod = "tasks.attachments.choose" | "tasks.attachments.paste";
function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Task attachment parameters must be an object.");
  return value as Record<string, unknown>;
}
function taskId(value: unknown): string {
  if (typeof value !== "string" || value.length < 1 || value.length > 128) throw new Error("Task id is invalid.");
  return value;
}
function ids(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length > 8 || value.some(id => typeof id !== "string" || !/^[0-9a-f-]{36}$/iu.test(id))
    || new Set(value).size !== value.length) throw new Error("Task attachment ids are invalid.");
  return value as string[];
}
export async function handleTaskAttachmentRequest(
  controller: ControlPlaneController, method: string, params: unknown,
  callShell: (method: AttachmentShellMethod, request: NativeTaskAttachmentRequest) => Promise<unknown>,
): Promise<unknown> {
  const store = controller.taskAttachments();
  if (method === "tasks.attachments.capabilities") return store.capabilities;
  const input = record(params);
  const id = taskId(input.taskId);
  if (method === "tasks.attachments.preview-image") {
    const source = input.sourceTaskId === undefined ? controller.taskDetail(id, 1).task : controller.taskHistorySource(id, taskId(input.sourceTaskId));
    const principal = source.agent.principalId;
    if (principal === null || typeof input.attachmentId !== "string") throw new Error("This Task image is unavailable.");
    if (input.offsetBytes === undefined) {
      const image = await store.readImage(source.id, input.attachmentId, principal);
      return { mimeType: image.mimeType, imageBase64: image.imageBase64 };
    }
    return store.readImageChunk(source.id, input.attachmentId, principal, input.offsetBytes as number);
  }
  if (method === "tasks.attachments.inspect") {
    const sourceId = input.sourceTaskId === undefined ? id : controller.taskHistorySource(id, taskId(input.sourceTaskId)).id;
    return store.inspect(sourceId, ids(input.attachmentIds));
  }
  if (method === "tasks.message.user.with-attachments") {
    if (typeof input.content !== "string" || input.content.length > 8_000 || typeof input.requestId !== "string") {
      throw new Error("The message text or send request identity is invalid.");
    }
    return controller.addTaskUserMessageWithAttachments({
      taskId: id, content: input.content, requestId: input.requestId, attachmentIds: ids(input.attachmentIds),
      ...(input.replyAnswer === undefined ? {} : { replyAnswer: input.replyAnswer as import("@sovereign/control-plane-contract").TaskReplyAnswer }),
    });
  }
  if (method !== "tasks.attachments.choose" && method !== "tasks.attachments.paste") throw new Error("Unknown task attachment operation.");
  const task = controller.taskDetail(id, 1).task;
  if (task.agent.principalId === null) throw new Error("Assign this task to a connected Agent before sharing files.");
  const result = record(await callShell(method, { taskId: id, taskTitle: task.title, projectRoot: task.projectRoot }));
  if (controller.taskDetail(id, 1).task.agent.principalId !== task.agent.principalId) {
    throw new Error("The task owner changed while files were being selected. Select them again.");
  }
  if (result.kind === "empty") return { kind: "empty", attachments: [] } satisfies DesktopTaskAttachmentBatch;
  if (result.kind === "files") {
    if (!Array.isArray(result.paths) || result.paths.length < 1 || result.paths.length > 8
      || result.paths.some(path => typeof path !== "string")) throw new Error("The native file selection is invalid.");
    return { kind: "files", attachments: await store.prepare(id, result.paths as string[]) } satisfies DesktopTaskAttachmentBatch;
  }
  if (method === "tasks.attachments.paste" && result.kind === "clipboard-image" && typeof result.path === "string") {
    return { kind: "clipboard-image", attachments: await store.prepare(id, [result.path], "clipboard-image") } satisfies DesktopTaskAttachmentBatch;
  }
  throw new Error("The native attachment result is unsupported. No message was sent.");
}
