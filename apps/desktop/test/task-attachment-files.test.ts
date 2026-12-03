import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { attachmentRequest, checkClipboardDimensions, checkClipboardPng, externalFiles, prepareClipboardSavePath, filePaths, saveNewClipboardPng } from "../src/task-attachment-files.js";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "scr-attachment-native-")); roots.push(root);
  const workspace = join(root, "workspace"); await mkdir(workspace);
  return { root, workspace };
}
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");

describe("native attachment boundaries", () => {
  it("requires the exact task and absolute workspace instead of accepting renderer file guesses", async () => {
    const { workspace } = await fixture();
    expect(attachmentRequest({ taskId: "task", taskTitle: "测试", projectRoot: workspace })).toEqual({ taskId: "task", taskTitle: "测试", projectRoot: workspace });
    expect(() => attachmentRequest({ taskId: "task", taskTitle: "测试", projectRoot: "relative" })).toThrow();
    expect(() => filePaths(["relative.png"])).toThrow();
    expect(() => filePaths(Array.from({ length: 9 }, () => join(workspace, "file")))).toThrow();
  });
  it("keeps copied file paths and distinguishes each external file without duplicating contents", async () => {
    const { root, workspace } = await fixture();
    const original = join(workspace, "图像-original.png"), outside = join(root, "outside.txt");
    await writeFile(original, png); await writeFile(outside, "source");
    expect(await externalFiles([original], workspace)).toEqual([]);
    expect(await externalFiles([outside], workspace)).toHaveLength(1);
    expect(filePaths([original, original])).toEqual([original]);
    expect(await readdir(workspace)).toEqual(["图像-original.png"]);
    expect(await readFile(original)).toEqual(png);
    await expect(externalFiles([workspace], workspace)).rejects.toThrow();
    await expect(externalFiles([join(workspace, "moved.png")], workspace)).rejects.toThrow();
  });
  it.skipIf(process.platform !== "win32")("saves new screenshot bytes exclusively and preserves an existing chosen file", async () => {
    const { workspace } = await fixture();
    const path = join(workspace, "saved.png");
    const target = await prepareClipboardSavePath(path, workspace);
    await saveNewClipboardPng(target, png);
    expect(await readFile(path)).toEqual(png);
    await expect(saveNewClipboardPng(target, Buffer.concat([png, Buffer.from("new")]))).rejects.toThrow("已存在");
    expect(await readFile(path)).toEqual(png);
    await expect(prepareClipboardSavePath(join(workspace, "wrong.txt"), workspace)).rejects.toThrow();
  });
  it("enforces pixel and encoded byte ceilings without silently reducing an image", () => {
    expect(() => checkClipboardDimensions(8192, 2048)).not.toThrow();
    for (const size of [[8193, 1], [4097, 4096], [0, 5], [1.5, 2]]) expect(() => checkClipboardDimensions(size[0]!, size[1]!)).toThrow();
    expect(() => checkClipboardPng(png)).not.toThrow();
    expect(() => checkClipboardPng(Buffer.alloc(6 * 1024 * 1024 + 1))).toThrow();
    expect(() => checkClipboardPng(Buffer.from("not a PNG"))).toThrow();
  });
  it.skipIf(process.platform !== "win32")("recognizes the selected screenshot's parent scope without granting that directory", async () => {
    const { root, workspace } = await fixture();
    expect((await prepareClipboardSavePath(join(workspace, "new.png"), workspace)).externalPath).toBeNull();
    expect((await prepareClipboardSavePath(join(root, "new.png"), workspace)).externalPath).toBe(join(root, "new.png"));
    await expect(prepareClipboardSavePath(join(root, "new.jpg"), workspace)).rejects.toThrow();
    expect(await readdir(workspace)).toEqual([]);
  });
});

describe.skipIf(process.platform !== "win32")("Windows screenshot destination identity", () => {
  it("rejects network, device, alternate streams and ambiguous destinations before writing", async () => {
    const { workspace } = await fixture(), original = join(workspace, "existing.txt");
    await writeFile(original, "preserve");
    const target = await prepareClipboardSavePath(join(workspace, "safe.png"), workspace);
    const stream = original + ":shot.png";
    const invalid = [
      stream,
      "\\\\localhost\\" + workspace[0] + "$" + workspace.slice(2) + "\\network.png",
      "\\\\?\\" + workspace + "\\device.png",
      workspace + "\\.\\ambiguous.png",
      join(workspace, "nul.png"),
      join(workspace, "x".repeat(4096), "large.png"),
    ];
    for (const path of invalid) {
      await expect(prepareClipboardSavePath(path, workspace)).rejects.toThrow();
      await expect(saveNewClipboardPng({ ...target, path }, png)).rejects.toThrow();
    }
    expect(await readFile(original, "utf8")).toBe("preserve");
    await expect(readFile(stream)).rejects.toThrow();
    expect(await readdir(workspace)).toEqual(["existing.txt"]);
  }, 60_000);
  it("rejects an existing parent junction before any image is created", async () => {
    const { root, workspace } = await fixture(), outside = join(root, "outside"), link = join(workspace, "link");
    await mkdir(outside); await symlink(outside, link, "junction");
    await expect(prepareClipboardSavePath(join(link, "image.png"), workspace)).rejects.toThrow("链接");
    expect(await readdir(outside)).toEqual([]);
  });
  it("rejects a directory or junction replacement after the save destination was confirmed", async () => {
    const { root, workspace } = await fixture(), parent = join(workspace, "images");
    await mkdir(parent);
    const target = await prepareClipboardSavePath(join(parent, "image.png"), workspace);
    await rename(parent, join(workspace, "original-images")); await mkdir(parent);
    await expect(saveNewClipboardPng(target, png)).rejects.toThrow("变化");
    expect(await readdir(parent)).toEqual([]);
    await rm(parent, { recursive: true }); const outside = join(root, "outside");
    await mkdir(outside); await symlink(outside, parent, "junction");
    await expect(saveNewClipboardPng(target, png)).rejects.toThrow("链接");
    expect(await readdir(outside)).toEqual([]);
    expect(await readdir(join(workspace, "original-images"))).toEqual([]);
  });
  it("saves a confirmed ordinary external PNG with the same pinned parent identity", async () => {
    const { root, workspace } = await fixture(), path = join(root, "confirmed.png");
    const target = await prepareClipboardSavePath(path, workspace);
    expect(target.externalPath).toBe(path);
    await saveNewClipboardPng(target, png);
    expect(await readFile(path)).toEqual(png);
  });
});
