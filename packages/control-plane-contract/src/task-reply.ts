/** Optional, host-rendered reply blocks. No executable markup or remote image URLs. */
export type TaskReplyLeaf =
  | { readonly type: "markdown"; readonly text: string }
  | { readonly type: "image"; readonly attachmentId: string; readonly alt: string };
export type TaskReplyBlock = TaskReplyLeaf
  | { readonly type: "tabs"; readonly tabs: readonly { readonly id: string; readonly label: string; readonly blocks: readonly TaskReplyLeaf[] }[] }
  | { readonly type: "choices"; readonly questionId: string; readonly prompt: string;
      readonly options: readonly { readonly id: string; readonly label: string }[];
      readonly answer?: { readonly optionId: string; readonly label: string; readonly messageId: string } };
export interface TaskReplyAnswer { readonly messageId: string; readonly questionId: string; readonly optionId: string }
export interface TaskImagePreview { readonly mimeType: "image/png" | "image/jpeg" | "image/webp"; readonly imageBase64: string; readonly offsetBytes?: number; readonly sizeBytes?: number; readonly nextOffsetBytes?: number | null }
export type TaskReplyInputLeaf = TaskReplyLeaf | { readonly type: "image"; readonly path: string; readonly alt: string };
export type TaskReplyInputBlock = TaskReplyInputLeaf
  | Omit<Extract<TaskReplyBlock, { type: "choices" }>, "answer">
  | { readonly type: "tabs"; readonly tabs: readonly { readonly id: string; readonly label: string; readonly blocks: readonly TaskReplyInputLeaf[] }[] };
