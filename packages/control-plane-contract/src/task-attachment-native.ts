/** Native shell selections are untrusted until the host validates the exact file identity. */
export interface NativeTaskAttachmentRequest {
  readonly taskId: string;
  readonly taskTitle: string;
  readonly projectRoot: string;
}

export type NativeTaskAttachmentResult =
  | { readonly kind: "files"; readonly paths: readonly string[] }
  | { readonly kind: "clipboard-image"; readonly path: string }
  | { readonly kind: "empty" };

export const TASK_ATTACHMENT_MAX_FILES = 8;
export const TASK_CLIPBOARD_IMAGE_MAX_BYTES = 6 * 1024 * 1024;
export const TASK_CLIPBOARD_IMAGE_MAX_SIDE = 8192;
export const TASK_CLIPBOARD_IMAGE_MAX_PIXELS = 16_777_216;
