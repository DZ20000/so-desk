import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { isAbsolute, parse, resolve, sep, win32 } from "node:path";
import { RuntimeError, type RuntimeErrorCode } from "@sovereign/runtime-core";

export interface AttachmentFileIdentity {
  readonly dev: string;
  readonly ino: string;
  readonly birthtimeNs: string;
  readonly mtimeNs: string;
  readonly ctimeNs: string;
  readonly size: string;
}
export interface AttachmentFileSnapshot {
  readonly path: string;
  readonly identity: AttachmentFileIdentity;
  readonly sizeBytes: number;
  readonly modifiedAt: string;
}
export function attachmentError(code: RuntimeErrorCode, message: string, status = 409): RuntimeError {
  return new RuntimeError(code, message, status);
}
function identity(info: BigIntStats): AttachmentFileIdentity {
  return { dev: String(info.dev), ino: String(info.ino), birthtimeNs: String(info.birthtimeNs),
    mtimeNs: String(info.mtimeNs), ctimeNs: String(info.ctimeNs), size: String(info.size) };
}
export function sameAttachmentFile(a: AttachmentFileIdentity, b: AttachmentFileIdentity): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs
    && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.size === b.size;
}
function normalized(path: string): string {
  return process.platform === "win32" ? path.toLocaleLowerCase("en-US") : path;
}
function localAbsolutePath(input: string): string {
  if (typeof input !== "string" || input.length === 0 || input.length > 4_096
    || /[\u0000-\u001f]/u.test(input) || !isAbsolute(input)) {
    throw attachmentError("ATTACHMENT_PATH_DENIED", "Select one absolute local file with the native file picker.", 403);
  }
  if (process.platform === "win32") {
    if (!/^[a-z]:[\\/]/iu.test(input) || input.slice(2).includes(":")) {
      throw attachmentError("ATTACHMENT_PATH_DENIED", "Network, device and alternate-stream paths cannot be referenced.", 403);
    }
    const segments = input.slice(3).split(/[\\/]/u);
    if (segments.some(part => part === "." || part === ".." || /[ .]$/u.test(part)
      || /[<>"|?*]/u.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part))) {
      throw attachmentError("ATTACHMENT_PATH_DENIED", "The selected file path is not an unambiguous local path.", 403);
    }
  }
  return resolve(input);
}
export async function snapshotAttachmentFile(input: string): Promise<AttachmentFileSnapshot> {
  const path = localAbsolutePath(input);
  const root = parse(path).root;
  let current = root;
  const parts = path.slice(root.length).split(sep).filter(Boolean);
  if (parts.length === 0) throw attachmentError("ATTACHMENT_NOT_FILE", "Choose a file, not a directory.", 400);
  for (let index = 0; index < parts.length; index += 1) {
    current = resolve(current, parts[index]!);
    const info = await lstat(current, { bigint: true });
    if (info.isSymbolicLink() || (index < parts.length - 1 && !info.isDirectory())) {
      throw attachmentError("ATTACHMENT_PATH_DENIED", "Referenced files cannot traverse symbolic links or junctions.", 403);
    }
    const canonical = await realpath(current);
    if (normalized(canonical) !== normalized(current)) {
      throw attachmentError("ATTACHMENT_PATH_DENIED", "The selected path changed or resolves through an alias.", 403);
    }
    if (index === parts.length - 1) {
      if (!info.isFile() || info.nlink !== 1n || info.ino === 0n) {
        throw attachmentError("ATTACHMENT_PATH_DENIED", "Choose an ordinary file with a verifiable single-file identity.", 403);
      }
      if (info.size > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw attachmentError("ATTACHMENT_TOO_LARGE", "The file size cannot be represented safely.", 413);
      }
      return { path: canonical, identity: identity(info), sizeBytes: Number(info.size),
        modifiedAt: new Date(Number(info.mtimeNs / 1_000_000n)).toISOString() };
    }
  }
  throw attachmentError("ATTACHMENT_NOT_FILE", "The selected file is unavailable.", 404);
}
export function attachmentScope(projectRoot: string, file: string): "workspace" | "single-file" {
  const relative = process.platform === "win32" ? win32.relative(projectRoot, file) : file.slice(resolve(projectRoot).length + 1);
  const contained = process.platform === "win32"
    ? relative.length > 0 && !relative.startsWith("..") && !win32.isAbsolute(relative)
    : file.startsWith(resolve(projectRoot) + sep);
  return contained ? "workspace" : "single-file";
}
export async function openAttachmentFile(path: string, expected: AttachmentFileIdentity): Promise<FileHandle> {
  const before = await snapshotAttachmentFile(path);
  if (!sameAttachmentFile(before.identity, expected)) {
    throw attachmentError("ATTACHMENT_CHANGED", "This file changed after it was attached. Select it again to share the current file.");
  }
  const handle = await open(before.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    const after = await snapshotAttachmentFile(path);
    if (!opened.isFile() || opened.nlink !== 1n
      || !sameAttachmentFile(identity(opened), expected) || !sameAttachmentFile(after.identity, expected)) {
      throw attachmentError("ATTACHMENT_CHANGED", "The referenced file changed while it was being opened.");
    }
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}
export async function readAttachmentBytes(
  path: string, expected: AttachmentFileIdentity, offsetBytes: number, maxBytes: number,
): Promise<{ readonly data: Buffer; readonly sizeBytes: number }> {
  const handle = await openAttachmentFile(path, expected);
  try {
    const sizeBytes = Number(expected.size);
    if (offsetBytes > sizeBytes) throw attachmentError("ATTACHMENT_RANGE", "The requested offset is beyond the file.", 400);
    const data = Buffer.alloc(Math.min(maxBytes, sizeBytes - offsetBytes));
    let length = 0;
    while (length < data.length) {
      const read = await handle.read(data, length, data.length - length, offsetBytes + length);
      if (read.bytesRead === 0) break;
      length += read.bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    const current = await snapshotAttachmentFile(path);
    if (length !== data.length || !sameAttachmentFile(identity(after), expected)
      || !sameAttachmentFile(current.identity, expected)) {
      throw attachmentError("ATTACHMENT_CHANGED", "The referenced file changed during the read. No content was returned.");
    }
    return { data, sizeBytes };
  } finally { await handle.close(); }
}
export function imageMime(data: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | null {
  const bytes = Buffer.from(data);
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}
export function attachmentInspectionState(error: unknown): "missing" | "changed" | "denied" {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : "";
  return code === "ENOENT" || code === "ENOTDIR" ? "missing" : code === "ATTACHMENT_CHANGED" ? "changed" : "denied";
}
