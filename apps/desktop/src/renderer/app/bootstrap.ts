/** Independent of React, its imports and its render lifetime. Never retries or restarts work. */
import "./startup.css";

export type StartupPhase = "loading" | "ready" | "error";
const COPY = {
  en: { loading: "Starting Sovereign…", error: "Sovereign could not display its interface.", close: "Close window",
    closeFailed: "The window could not be closed. Try again." },
  "zh-CN": { loading: "正在启动 Sovereign…", error: "Sovereign 界面暂时无法显示。", close: "关闭窗口",
    closeFailed: "未能关闭窗口，请重试。" },
} as const;

function startupLocale(): keyof typeof COPY {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem("sovereign.ui.settings.v1") ?? "null");
    const language = saved !== null && typeof saved === "object" ? (saved as { language?: unknown }).language : undefined;
    if (language === "zh-CN" || language === "en") return language;
  } catch { /* use the system language */ }
  return navigator.language.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

export interface StartupView {
  readonly element: HTMLElement;
  readonly phase: StartupPhase;
  setPhase(phase: StartupPhase, detail?: string): void;
}
export interface StartupOptions {
  /** Only an existing shell Close command. null deliberately disables Close in preflight windows. */
  readonly close?: (() => Promise<void>) | null | undefined;
}

export function createStartupView(doc: Document = document, options: StartupOptions = {}): StartupView {
  const copy = COPY[startupLocale()];
  const element = doc.getElementById("startup-state") ?? doc.createElement("div");
  element.id = "startup-state";
  element.dataset.testid = "startup-state";
  element.className = "startup-state";
  const message = doc.createElement("p");
  message.className = "startup-message";
  const detail = doc.createElement("p");
  detail.className = "startup-detail";
  detail.dataset.testid = "startup-error";
  const close = doc.createElement("button");
  close.type = "button";
  close.className = "startup-close";
  close.dataset.testid = "startup-close";
  close.textContent = copy.close;
  close.hidden = true;
  const feedback = doc.createElement("p");
  feedback.className = "startup-detail";
  feedback.dataset.testid = "startup-close-feedback";
  feedback.setAttribute("role", "alert");
  feedback.hidden = true;
  const closeAction = (): (() => Promise<void>) | null => {
    if (options.close !== undefined) return options.close;
    const chrome = window.sovereignWindow;
    return chrome === undefined ? null : () => chrome.close();
  };
  close.addEventListener("click", () => {
    const action = closeAction();
    if (close.disabled || action === null) return;
    close.disabled = true;
    feedback.hidden = true;
    void (async () => {
      try { await action(); }
      catch {
        close.disabled = false;
        feedback.textContent = copy.closeFailed;
        feedback.hidden = false;
      }
    })();
  });
  element.replaceChildren(message, detail, close, feedback);
  if (element.parentElement === null) doc.body.prepend(element);
  let phase: StartupPhase = "loading";
  function setPhase(next: StartupPhase, text?: string): void {
    // A commit continuation must never turn a concurrent fatal error back into "ready".
    if (phase === "error") return;
    phase = next;
    element.dataset.phase = phase;
    element.hidden = phase === "ready";
    element.setAttribute("role", phase === "error" ? "alert" : "status");
    element.setAttribute("aria-live", phase === "error" ? "assertive" : "polite");
    message.textContent = phase === "error" ? copy.error : copy.loading;
    detail.textContent = phase === "error" ? (text ?? "") : "";
    detail.hidden = phase !== "error" || detail.textContent.length === 0;
    close.hidden = phase !== "error" || closeAction() === null;
  }
  setPhase("loading");
  return { element, get phase() { return phase; }, setPhase };
}

export function describeStartupError(error: unknown): string {
  return (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).slice(0, 1024);
}
