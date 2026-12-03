import { dialog, safeStorage, type BrowserWindow } from "electron";
import type { ControlPlanePrompt, ControlPlaneShellPort, ProtectedSecretRestore } from "@sovereign/control-plane";
import type { NativeTaskAttachmentRequest, NativeTaskAttachmentResult } from "./shared.js";
import { ElectronTaskAttachments } from "./task-attachments-native.js";
import { taskAttachmentParent } from "./electron-task-windows.js";

export class ElectronControlPlaneShellPort implements ControlPlaneShellPort {
  readonly #parentWindow: () => BrowserWindow | null;
  readonly #taskAttachments: ElectronTaskAttachments;

  constructor(parentWindow: () => BrowserWindow | null) {
    this.#parentWindow = parentWindow;
    this.#taskAttachments = new ElectronTaskAttachments(taskId => taskAttachmentParent(taskId, parentWindow()));
  }

  chooseTaskAttachments(request: NativeTaskAttachmentRequest): Promise<NativeTaskAttachmentResult> {
    return this.#taskAttachments.choose(request);
  }
  pasteTaskAttachments(request: NativeTaskAttachmentRequest): Promise<NativeTaskAttachmentResult> {
    return this.#taskAttachments.paste(request);
  }

  async chooseWorkspace(): Promise<string | null> {
    const options: Electron.OpenDialogOptions = {
      title: "Choose an authorized workspace",
      buttonLabel: "Use this workspace",
      properties: ["openDirectory", "createDirectory"],
    };
    const parent = this.#parentWindow();
    const result = parent === null
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(parent, options);
    return result.canceled ? null : result.filePaths[0] ?? null;
  }

  async chooseSecureTunnelExecutable(): Promise<string | null> {
    const options: Electron.OpenDialogOptions = {
      title: "Choose OpenAI Secure MCP Tunnel connector",
      buttonLabel: "Use this connector",
      properties: ["openFile"],
      filters: [{ name: "tunnel-client.exe", extensions: ["exe"] }],
    };
    const parent = this.#parentWindow();
    const result = parent === null
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(parent, options);
    return result.canceled ? null : result.filePaths[0] ?? null;
  }

  async protectSecret(value: string): Promise<string | null> {
    try {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) {
        return null;
      }
      return (await safeStorage.encryptStringAsync(value)).toString("base64");
    } catch {
      return null;
    }
  }

  async restoreSecret(encoded: string): Promise<ProtectedSecretRestore | null> {
    try {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) {
        return null;
      }
      const encrypted = Buffer.from(encoded, "base64");
      if (encrypted.byteLength === 0) {
        return null;
      }
      const decrypted = await safeStorage.decryptStringAsync(encrypted);
      const value = decrypted.result.trim();
      if (value.length < 16 || value.length > 4_096 || /[\r\n\0]/u.test(value)) {
        return null;
      }
      if (!decrypted.shouldReEncrypt) {
        return { value, encoded };
      }
      return {
        value,
        encoded: (await safeStorage.encryptStringAsync(value)).toString("base64"),
      };
    } catch {
      return null;
    }
  }

  async prompt(request: ControlPlanePrompt): Promise<number> {
    const options: Electron.MessageBoxOptions = {
      type: request.type,
      title: request.title,
      message: request.message,
      detail: request.detail,
      buttons: [...request.buttons],
      defaultId: request.defaultId,
      cancelId: request.cancelId,
      noLink: true,
    };
    const parent = this.#parentWindow();
    const result = parent === null
      ? await dialog.showMessageBox(options)
      : await dialog.showMessageBox(parent, options);
    return result.response;
  }
}
