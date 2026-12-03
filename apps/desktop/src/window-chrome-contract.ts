export const WINDOW_CHROME_CHANNEL = "sovereign:window-chrome";
export const WINDOW_CHROME_CHANGED_CHANNEL = "sovereign:window-chrome-changed";

export type WindowChromeTheme = "light" | "dark" | "system";
export type WindowLayoutMode = "full" | "simple";
export interface WindowChromeState {
  readonly maximized: boolean;
  /** Selected native backdrop; the operating system may render its opaque fallback. */
  readonly material: "mica" | "solid";
}
export type WindowChromeRequest =
  | { readonly action: "readState" | "minimize" | "toggleMaximize" | "close" | "startDragging" }
  | { readonly action: "setTheme"; readonly theme: WindowChromeTheme }
  | { readonly action: "setLayoutMode"; readonly mode: WindowLayoutMode };

interface WindowChromeCommands {
  readState(): Promise<WindowChromeState>;
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  setTheme(theme: WindowChromeTheme): Promise<void>;
  setLayoutMode(mode: WindowLayoutMode): Promise<void>;
  onStateChanged(listener: (state: WindowChromeState) => void): () => void;
}

/** Local shell only; deliberately separate from runtime/MCP and approval APIs. */
export type SovereignWindowChromeApi = WindowChromeCommands & (
  | { readonly dragMode: "native" }
  | { readonly dragMode: "command"; startDragging(): Promise<void> }
);

export function parseWindowChromeRequest(value: unknown): WindowChromeRequest {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Window command is invalid.");
  const request = value as Record<string, unknown>;
  const keys = Object.keys(request);
  if (typeof request.action !== "string" || !keys.includes("action")) throw new Error("Window command is invalid.");
  if (request.action === "setTheme") {
    if (keys.length !== 2 || !keys.includes("theme") || typeof request.theme !== "string" || !["light", "dark", "system"].includes(request.theme)) throw new Error("Window command is invalid.");
    return { action: "setTheme", theme: request.theme as WindowChromeTheme };
  }
  if (request.action === "setLayoutMode") {
    if (keys.length !== 2 || !keys.includes("mode") || (request.mode !== "full" && request.mode !== "simple")) throw new Error("Window command is invalid.");
    return { action: "setLayoutMode", mode: request.mode };
  }
  if (keys.length !== 1 || !["readState", "minimize", "toggleMaximize", "close", "startDragging"].includes(request.action)) throw new Error("Window command is invalid.");
  return { action: request.action as Exclude<WindowChromeRequest["action"], "setTheme" | "setLayoutMode"> };
}
