import { clipboard, dialog, type BrowserWindow } from "electron";
import { join } from "node:path";
import type { NativeTaskAttachmentRequest, NativeTaskAttachmentResult } from "@sovereign/control-plane-contract";
import { attachmentRequest, checkClipboardDimensions, checkClipboardPng, externalFiles, prepareClipboardSavePath, filePaths, saveNewClipboardPng } from "./task-attachment-files.js";
import { readClipboardFilePaths } from "./task-attachment-clipboard.js";

const EMPTY: NativeTaskAttachmentResult = { kind: "empty" };

export class ElectronTaskAttachments {
  constructor(private readonly parentWindow: (taskId: string) => BrowserWindow | null) {}

  async #confirm(request: NativeTaskAttachmentRequest, paths: readonly string[], image = false): Promise<boolean> {
    const options: Electron.MessageBoxOptions = {
      type: "question", title: image ? "保存并附加图片" : "授权本任务只读",
      message: image ? "剪贴板中是图片像素，没有原始文件路径。" : "将文件路径附加至「" + request.taskTitle + "」",
      detail: image
        ? "继续会将图片保存为新的 PNG 文件。保存后可由本任务只读访问；移除附件不会删除已保存图片。"
        : paths.join("\n") + "\n\n仅授权此任务读取上面明确列出的单个文件。不授权父文件夹或其他文件，不复制原文件内容。",
      buttons: ["取消", image ? "保存并附加" : "授权此任务只读"], defaultId: 0, cancelId: 0, noLink: true,
    };
    const parent = this.parentWindow(request.taskId);
    return (parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options)).response === 1;
  }

  async choose(input: NativeTaskAttachmentRequest): Promise<NativeTaskAttachmentResult> {
    const request = attachmentRequest(input);
    const options: Electron.OpenDialogOptions = {
      title: "为「" + request.taskTitle + "」选择文件（授权本任务只读）", defaultPath: request.projectRoot,
      buttonLabel: "授权此任务只读", properties: ["openFile", "multiSelections"],
    };
    const parent = this.parentWindow(request.taskId);
    const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    if (picked.canceled || picked.filePaths.length === 0) return EMPTY;
    const paths = filePaths(picked.filePaths), external = await externalFiles(paths, request.projectRoot);
    if (external.length > 0 && !await this.#confirm(request, external)) return EMPTY;
    return { kind: "files", paths };
  }

  async paste(input: NativeTaskAttachmentRequest): Promise<NativeTaskAttachmentResult> {
    const request = attachmentRequest(input), paths = await readClipboardFilePaths();
    if (paths.length > 0) {
      const external = await externalFiles(paths, request.projectRoot);
      if (!await this.#confirm(request, external.length > 0 ? [...new Set([...paths, ...external])] : paths)) return EMPTY;
      return { kind: "files", paths };
    }
    const image = clipboard.readImage();
    if (image.isEmpty()) return EMPTY;
    const { width, height } = image.getSize();
    checkClipboardDimensions(width, height);
    const png = image.toPNG(); checkClipboardPng(png);
    if (!await this.#confirm(request, [], true)) return EMPTY;
    const options: Electron.SaveDialogOptions = {
      title: "保存并附加至「" + request.taskTitle + "」", buttonLabel: "保存并附加",
      defaultPath: join(request.projectRoot, "Screenshot-" + new Date().toISOString().replace(/[:.]/gu, "-") + ".png"),
      filters: [{ name: "PNG 图片", extensions: ["png"] }],
      properties: ["createDirectory", "showOverwriteConfirmation"],
    };
    const parent = this.parentWindow(request.taskId);
    const picked = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
    if (picked.canceled || !picked.filePath) return EMPTY;
    const target = await prepareClipboardSavePath(picked.filePath, request.projectRoot);
    if (target.externalPath !== null && !await this.#confirm(request, [target.externalPath])) return EMPTY;
    await saveNewClipboardPng(target, png);
    return { kind: "clipboard-image", path: picked.filePath };
  }
}
