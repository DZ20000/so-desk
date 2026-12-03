import type {
  DesktopDirectToolName,
  DesktopRendererHandoff,
  SovereignDesktopApi,
} from "../../shared.js";
import type { SovereignWindowChromeApi } from "../../window-chrome-contract.js";

/** The typed desktop bridge installed by the Electron preload or the Tauri bridge. */
export function desktopApi(): SovereignDesktopApi {
  const api = (window as Partial<Window>).sovereign;
  if (api === undefined || api === null) throw new Error("The Sovereign desktop bridge is unavailable.");
  return api;
}

/** Direct tools keep the existing allowlisted bridge method; nothing here widens it. */
export async function invokeTool<T>(
  name: DesktopDirectToolName,
  input: Readonly<Record<string, unknown>>,
): Promise<T> {
  return await desktopApi().invokeTool<T>(name, input);
}

export function windowChrome(): SovereignWindowChromeApi | null {
  return (window as Partial<Window>).sovereignWindow ?? null;
}

let handoffTaken = false;
/** The renderer-update handoff is read once, when the application mounts. */
export function takeRendererHandoff(): DesktopRendererHandoff | null {
  if (handoffTaken) return null;
  handoffTaken = true;
  return window.__SOVEREIGN_RENDERER_HANDOFF__ ?? null;
}
