import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { DesktopRendererHandoff } from "@sovereign/control-plane-contract";
import { createStartupView, describeStartupError } from "../../desktop/src/renderer/app/bootstrap.js";
import { applyTauriUiScale, installTauriSovereignBridge } from "./bridge.js";
import { isTaskWindowLabel } from "./task-windows.js";

const RENDERER_BRIDGE_API_VERSION = 1;
type UiStartupStage = "zoom" | "bridge" | "handoff" | "renderer" | "ready";

function rendererReleaseIdFromLocation(): string | null {
  const match = /^\/release\/([a-z0-9][a-z0-9._-]{0,127})\//u.exec(window.location.pathname);
  return match?.[1] ?? null;
}
function rendererActivationIdFromLocation(): string | null {
  return new URL(window.location.href).searchParams.get("rendererActivation");
}

let startupStage: UiStartupStage = "zoom";
let startupError: string | null = null;
const currentWindow = getCurrentWindow();
const rendererReleaseId = rendererReleaseIdFromLocation();
const rendererActivationId = rendererActivationIdFromLocation();
// The recovery view and existing bounded Close work even if bridge setup fails.
const startup = createStartupView(document, {
  close: currentWindow.label === "main"
    ? () => invoke<void>("window_chrome", { request: { action: "close" } })
    : isTaskWindowLabel(currentWindow.label) ? () => invoke<void>("task_window_chrome", { request: { action: "close" } }) : null,
});
let renderer: typeof import("../../desktop/src/renderer/app/main.js") | null = null;
let readyAcknowledged = false;
let lateFailureReported = false;

function readinessPayload() {
  return {
    href: window.location.href, title: document.title, readyState: document.readyState,
    appChildCount: startupError === null ? document.querySelector("#app")?.childElementCount ?? 0 : 0,
    startupStage, startupError, windowLabel: currentWindow.label,
    rendererReleaseId, rendererActivationId, rendererBridgeApiVersion: RENDERER_BRIDGE_API_VERSION,
  };
}
function showFailure(error: unknown): void {
  if (startupError !== null) return;
  startupError = describeStartupError(error);
  startup.setPhase("error", startupError);
  console.error("Sovereign UI startup failed.", error);
}
function reportLateFailure(): void {
  if (!readyAcknowledged || lateFailureReported || startupError === null) return;
  lateFailureReported = true;
  // This is one honest negative readiness notification, not an operation replay.
  void invoke("ui_ready", { payload: readinessPayload() }).catch(() => undefined);
}
function onRendererFatal(error: unknown): void {
  startupStage = "renderer";
  showFailure(error);
  reportLateFailure();
}

try {
  await applyTauriUiScale(1.1);
  startupStage = "bridge";
  installTauriSovereignBridge();
  startupStage = "handoff";
  const rendererHandoff = currentWindow.label === "main"
    ? await invoke<DesktopRendererHandoff | null>("renderer_update_take_handoff").catch(() => null) : null;
  Object.defineProperty(window, "__SOVEREIGN_RENDERER_HANDOFF__", {
    value: rendererHandoff, configurable: false, enumerable: false, writable: false,
  });
  startupStage = "renderer";
  const container = document.querySelector<HTMLElement>("#app");
  if (container === null) throw new Error("The application root is missing.");
  renderer = await import("../../desktop/src/renderer/app/main.js");
  await renderer.mount(container, { requireNonce: true, onFatal: onRendererFatal });
  startup.setPhase("ready");
  if (startupError === null) startupStage = "ready";
} catch (error) {
  showFailure(error);
}

const initialPayload = readinessPayload();
try {
  await invoke("ui_ready", { payload: initialPayload });
  readyAcknowledged = initialPayload.startupError === null;
  // A fatal render can occur while the initial native acknowledgement is pending.
  reportLateFailure();
} catch (error) {
  if (startupError === null) {
    showFailure(error);
    renderer?.unmount();
  }
  throw error;
}

if (rendererActivationId !== null && startupError === null) {
  const settledUrl = new URL(window.location.href);
  settledUrl.searchParams.delete("rendererActivation");
  window.history.replaceState(window.history.state, "", settledUrl);
}
if (startupError !== null) {
  throw new Error(`Sovereign UI startup failed during ${startupStage}: ${startupError}`);
}
