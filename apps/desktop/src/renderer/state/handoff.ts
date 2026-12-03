import { DESKTOP_RENDERER_HANDOFF_SCHEMA_VERSION, type DesktopRendererHandoff } from "../../shared.js";
import { readRoute } from "./router.js";

/** Describes where the operator is, so an activated renderer update can reopen the same place. */
export function captureRendererHandoff(): DesktopRendererHandoff {
  const route = readRoute();
  const content = document.querySelector<HTMLElement>('[data-testid="route-content"]:not([hidden]) [data-handoff-scroll]');
  return {
    schemaVersion: DESKTOP_RENDERER_HANDOFF_SCHEMA_VERSION,
    view: route.id,
    settingsTab: route.id === "settings" ? route.section : null,
    scrollTop: Math.max(0, Math.round(content?.scrollTop ?? 0)),
  };
}
