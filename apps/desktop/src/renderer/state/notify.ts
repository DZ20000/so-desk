import { createStore, useStore } from "./store.js";

export type NoticeTone = "info" | "success" | "warning" | "error";
export interface Notice { readonly id: number; readonly tone: NoticeTone; readonly message: string; readonly detail?: string }

const notices = createStore<readonly Notice[]>([]);
let sequence = 0;
const MAX_VISIBLE = 3;

/** Shows a short notification at the top of the content plane. Errors stay until dismissed. */
export function notify(notice: { tone?: NoticeTone | undefined; message: string; detail?: string | undefined }): void {
  const entry: Notice = {
    id: ++sequence,
    tone: notice.tone ?? "info",
    message: notice.message,
    ...(notice.detail === undefined ? {} : { detail: notice.detail }),
  };
  notices.set((current) => [...current, entry].slice(-MAX_VISIBLE));
  if (entry.tone !== "error") window.setTimeout(() => dismissNotice(entry.id), 5000);
}

export function dismissNotice(id: number): void {
  notices.set((current) => current.filter((notice) => notice.id !== id));
}

export function useNotices(): readonly Notice[] { return useStore(notices); }
