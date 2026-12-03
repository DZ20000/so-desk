import { BrowserWindow, ipcMain, screen, type IpcMainInvokeEvent } from "electron";
import type { DesktopRunBase, DesktopTaskDetail } from "./shared.js";
import { configureElectronWindowChrome, electronWindowChromeOptions } from "./electron-window-chrome.js";
import {
  TASK_WINDOW_CHANNEL, TASK_WINDOW_WORKBENCH_CHANNEL, parseTaskWindowRequest,
  type DesktopWindowContext, type TaskWindowOpenResult,
} from "./task-window-contract.js";

interface TaskWindowController {
  taskDetail(taskId: string, messageLimit?: number): Promise<DesktopTaskDetail>;
  attachTaskWindow(window: BrowserWindow): void;
  detachTaskWindow(window: BrowserWindow): void;
  broadcast(): void;
}
interface Options {
  readonly controller: TaskWindowController;
  readonly mainWindow: () => BrowserWindow | null;
  readonly preloadPath: string;
  readonly rendererUrl: string;
  readonly isPackaged: boolean;
}
interface Entry { readonly window: BrowserWindow; readonly taskId: string }
const attachmentSenders = new Map<string, BrowserWindow>();

/** Only set around an authenticated native attachment request, never by renderer arguments. */
export function taskAttachmentParent(taskId: string, fallback: BrowserWindow | null): BrowserWindow | null {
  const window = attachmentSenders.get(taskId);
  return window !== undefined && !window.isDestroyed() ? window : fallback;
}

export class ElectronTaskWindows {
  readonly #entries = new Map<string, Entry>();
  readonly #opening = new Map<string, Promise<TaskWindowOpenResult>>();
  constructor(private readonly options: Options) {}

  context(event: IpcMainInvokeEvent): DesktopWindowContext {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window === null || window.isDestroyed() || event.senderFrame !== event.sender.mainFrame ||
        event.senderFrame.url !== this.options.rendererUrl) throw new Error("Task windows require a registered application frame.");
    if (window === this.options.mainWindow()) return { kind: "main" };
    for (const entry of this.#entries.values()) {
      if (entry.window === window) return { kind: "task", taskId: entry.taskId };
    }
    throw new Error("The Task window is not registered.");
  }

  window(event: IpcMainInvokeEvent): BrowserWindow {
    this.context(event);
    return BrowserWindow.fromWebContents(event.sender)!;
  }

  assertTaskSender(event: IpcMainInvokeEvent, taskId?: string | null): void {
    const context = this.context(event);
    if (context.kind === "task" && taskId !== null && taskId !== context.taskId) {
      throw new Error("This window is bound to a different Task.");
    }
  }

  filterRuns<T extends DesktopRunBase>(event: IpcMainInvokeEvent, runs: readonly T[]): readonly T[] {
    const context = this.context(event);
    return context.kind === "main" ? runs : runs.filter(run => this.#runTaskId(run) === context.taskId);
  }

  assertRun(event: IpcMainInvokeEvent, run: DesktopRunBase): void {
    const context = this.context(event);
    if (context.kind === "task" && this.#runTaskId(run) !== context.taskId) throw new Error("The run does not belong to this Task.");
  }

  #runTaskId(run: DesktopRunBase & { readonly taskId?: unknown }): string | null {
    const explicit = (value: unknown) => typeof value === "string" && value.length > 0 && value.trim() === value ? value : null;
    const direct = explicit(run.taskId), metadata = explicit(run.metadata.taskId);
    return direct !== null && metadata !== null && direct !== metadata ? null : direct ?? metadata;
  }

  async withAttachmentSender<T>(event: IpcMainInvokeEvent, taskId: string, action: () => Promise<T>): Promise<T> {
    this.assertTaskSender(event, taskId);
    if (attachmentSenders.has(taskId)) throw new Error("Another attachment dialog for this Task is already open.");
    const window = this.window(event);
    attachmentSenders.set(taskId, window);
    try { return await action(); }
    finally { if (attachmentSenders.get(taskId) === window) attachmentSenders.delete(taskId); }
  }

  register(): void {
    ipcMain.handle(TASK_WINDOW_CHANNEL, async (event, input: unknown) => {
      const context = this.context(event);
      const request = parseTaskWindowRequest(input);
      if (request.action === "readContext") return context;
      this.assertTaskSender(event, request.taskId);
      if (request.action === "showInWorkbench") {
        const detail = await this.options.controller.taskDetail(request.taskId, 1);
        if (detail.task.id !== request.taskId) throw new Error("The Task identity changed.");
        const main = this.options.mainWindow();
        if (main === null || main.isDestroyed()) throw new Error("The workbench window is unavailable.");
        if (main.isMinimized()) main.restore();
        main.show();
        main.webContents.send(TASK_WINDOW_WORKBENCH_CHANNEL, request.taskId);
        main.focus();
        return;
      }
      return await this.open(request.taskId, this.window(event), request.beside);
    });
  }

  async open(taskId: string, source: BrowserWindow, beside: boolean): Promise<TaskWindowOpenResult> {
    const pending = this.#opening.get(taskId);
    if (pending !== undefined) {
      await pending;
      return this.#focus(taskId, source, beside);
    }
    if (this.#entries.has(taskId)) return this.#focus(taskId, source, beside);
    const opening = this.#create(taskId, source, beside);
    this.#opening.set(taskId, opening);
    try { return await opening; }
    finally { if (this.#opening.get(taskId) === opening) this.#opening.delete(taskId); }
  }

  #focus(taskId: string, source: BrowserWindow, beside: boolean): TaskWindowOpenResult {
    const entry = this.#entries.get(taskId);
    if (entry === undefined || entry.window.isDestroyed()) throw new Error("The Task window closed while opening.");
    if (beside && source !== entry.window) this.#place(entry.window, source, true);
    if (entry.window.isMinimized()) entry.window.restore();
    entry.window.show(); entry.window.focus();
    return { taskId, outcome: "focused" };
  }

  #place(window: BrowserWindow, source: BrowserWindow, beside: boolean): void {
    if (source.isDestroyed()) return;
    const area = screen.getDisplayMatching(source.getBounds()).workArea;
    const current = source.getBounds();
    let x = current.x + 48, y = current.y + 40;
    let width = Math.min(600, area.width), height = Math.min(760, area.height);
    if (beside) {
      const [minimum] = source.getMinimumSize();
      if (typeof minimum !== "number" || !Number.isFinite(minimum) || minimum <= 0) {
        throw new Error("The source window minimum size is unavailable.");
      }
      if (area.width < minimum + 360 + 12) throw new Error("This display is too narrow to place both windows side by side.");
      const firstWidth = Math.max(minimum, Math.min(current.width, Math.floor((area.width - 12) / 2)));
      if (source.isMaximized()) source.unmaximize();
      source.setBounds({ x: area.x, y: area.y, width: firstWidth, height: area.height });
      x = area.x + firstWidth + 12; y = area.y;
      width = area.width - firstWidth - 12; height = area.height;
    }
    window.setBounds({
      x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
      y: Math.max(area.y, Math.min(y, area.y + area.height - height)), width, height,
    });
  }

  async #create(taskId: string, source: BrowserWindow, beside: boolean): Promise<TaskWindowOpenResult> {
    if (this.#entries.size >= 8) throw new Error("Close a Task window before opening another one.");
    const detail = await this.options.controller.taskDetail(taskId, 1);
    if (detail.task.id !== taskId) throw new Error("The Task identity changed.");
    if (source.isDestroyed()) throw new Error("The source window closed while opening.");
    // Different Tasks can finish their reads concurrently, so check the bound again.
    if (this.#entries.size >= 8) throw new Error("Close a Task window before opening another one.");
    const window = new BrowserWindow({
      width: 600, height: 760, minWidth: 360, minHeight: 560, show: false,
      autoHideMenuBar: true, backgroundColor: "#181818",
      title: detail.task.title.replace(/[\r\n\0]/gu, " ").slice(0, 160) + " — Sovereign",
      ...electronWindowChromeOptions(),
      webPreferences: {
        preload: this.options.preloadPath, zoomFactor: 1.1, contextIsolation: true,
        nodeIntegration: false, sandbox: true, webSecurity: true, allowRunningInsecureContent: false,
        devTools: !this.options.isPackaged,
      },
    });
    this.#entries.set(taskId, { window, taskId });
    configureElectronWindowChrome(window);
    this.options.controller.attachTaskWindow(window);
    window.on("closed", () => {
      if (this.#entries.get(taskId)?.window === window) this.#entries.delete(taskId);
      this.options.controller.detachTaskWindow(window);
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event, url) => { if (url !== this.options.rendererUrl) event.preventDefault(); });
    window.webContents.on("will-attach-webview", event => event.preventDefault());
    try {
      this.#place(window, source, beside);
      await window.loadURL(this.options.rendererUrl);
      this.options.controller.broadcast();
      window.show(); window.focus();
      return { taskId, outcome: "opened" };
    } catch (error) {
      if (!window.isDestroyed()) window.destroy();
      throw error;
    }
  }
}
