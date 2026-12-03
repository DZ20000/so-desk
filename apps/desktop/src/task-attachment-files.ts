import { realpath, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import {
  TASK_ATTACHMENT_MAX_FILES, TASK_CLIPBOARD_IMAGE_MAX_BYTES, TASK_CLIPBOARD_IMAGE_MAX_PIXELS, TASK_CLIPBOARD_IMAGE_MAX_SIDE,
  type NativeTaskAttachmentRequest,
} from "@sovereign/control-plane-contract";

import { pinWindowsPngTarget, writeWindowsPinnedPng, type WindowsPngTarget } from "./task-attachment-save-windows.js";

export interface PreparedClipboardSave extends WindowsPngTarget { readonly externalPath: string | null }

export function attachmentRequest(value: unknown): NativeTaskAttachmentRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("附件请求无效。");
  const request = value as Record<string, unknown>;
  if (typeof request.taskId !== "string" || !request.taskId || request.taskId.length > 128 ||
      typeof request.taskTitle !== "string" || !request.taskTitle || request.taskTitle.length > 512 ||
      typeof request.projectRoot !== "string" || !isAbsolute(request.projectRoot) || request.projectRoot.length > 32768 ||
      [request.taskId, request.taskTitle, request.projectRoot].some(item => /[\0\r\n]/u.test(item as string))) {
    throw new Error("附件请求缺少明确的任务或工作区。");
  }
  return request as unknown as NativeTaskAttachmentRequest;
}

export function filePaths(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > TASK_ATTACHMENT_MAX_FILES ||
      !value.every(path => typeof path === "string" && path.length > 0 && path.length <= 32768 && isAbsolute(path) && !/[\0\r\n]/u.test(path))) {
    throw new Error("每次最多附加 8 个本地文件；路径必须完整有效。");
  }
  const seen = new Set<string>();
  return (value as string[]).filter(path => {
    const key = process.platform === "win32" ? path.toLowerCase() : path;
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}

export function insideRoot(root: string, path: string): boolean {
  const part = relative(root, path);
  return part === "" || (!isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep));
}

export async function externalFiles(paths: readonly string[], projectRoot: string): Promise<string[]> {
  const root = await realpath(projectRoot);
  const external: string[] = [];
  for (const path of paths) {
    const actual = await realpath(path);
    if (!(await stat(actual)).isFile()) throw new Error("只能附加普通文件；文件夹不会获得授权。");
    if (!insideRoot(root, actual)) external.push(actual);
  }
  return external;
}

export async function prepareClipboardSavePath(path: string, projectRoot: string): Promise<PreparedClipboardSave> {
  if (!isAbsolute(path) || /[\0\r\n]/u.test(path) || extname(path).toLowerCase() !== ".png") throw new Error("请选择完整的新 PNG 文件路径。");
  // This rejects every reparse ancestor before consent. Save reopens and pins
  // the same volume/file-index chain, so a later directory replacement fails.
  const target = await pinWindowsPngTarget(path);
  const parent = await realpath(dirname(path)), root = await realpath(projectRoot);
  return { ...target, externalPath: insideRoot(root, parent) ? null : join(parent, basename(path)) };
}

export function checkClipboardDimensions(width: number, height: number): void {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      width > TASK_CLIPBOARD_IMAGE_MAX_SIDE || height > TASK_CLIPBOARD_IMAGE_MAX_SIDE ||
      width * height > TASK_CLIPBOARD_IMAGE_MAX_PIXELS) {
    throw new Error("剪贴板图片超过限制：宽高各不超过 8192，像素总数不超过 16,777,216。");
  }
}

export function checkClipboardPng(png: Uint8Array): void {
  if (png.byteLength < 8 || png.byteLength > TASK_CLIPBOARD_IMAGE_MAX_BYTES ||
      ![137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => png[index] === byte)) {
    throw new Error("剪贴板图片必须是完整 PNG，且不超过 6 MiB；不会静默压缩或截断。");
  }
}

export async function saveNewClipboardPng(target: PreparedClipboardSave, png: Uint8Array): Promise<void> {
  checkClipboardPng(png);
  await writeWindowsPinnedPng(target, png);
}
