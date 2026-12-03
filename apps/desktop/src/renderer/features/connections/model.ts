import type { DesktopGeminiConnectionStatus, DesktopRuntimeState } from "../../../shared.js";
import type { StatusKind } from "../../ui/index.js";

export type Tone = "ok" | "warning" | "error" | "neutral";
export const TUNNEL_ID_PATTERN = /^tunnel_[a-f0-9]{32}$/u;

export function toneGlyph(tone: Tone): StatusKind {
  return tone === "ok" ? "ok" : tone === "warning" ? "warning" : tone === "error" ? "error" : "neutral";
}

export type TunnelStateKey =
  | "notInstalled" | "missing" | "circuit" | "attention" | "retry" | "error" | "trust" | "notConfigured"
  | "keyMissing" | "ready" | "starting" | "connecting" | "stopping" | "stopped";

/** Same precedence as the existing tunnelDisplayState(), returning a message key. */
export function tunnelState(state: DesktopRuntimeState): { readonly key: TunnelStateKey; readonly tone: Tone } {
  const tunnel = state.secureTunnel;
  if (!tunnel.clientAvailable) return tunnel.tunnelId === null ? { key: "notInstalled", tone: "neutral" } : { key: "missing", tone: "warning" };
  if (tunnel.controlPlaneRouting.lifecycle === "circuit-open") return { key: "circuit", tone: "error" };
  if (tunnel.controlPlaneRouting.lifecycle === "needs-attention") return { key: "attention", tone: "error" };
  if (tunnel.nextReconnectAt !== null) return { key: "retry", tone: "warning" };
  if (tunnel.errorMessage !== null || tunnel.phase === "error") return { key: "error", tone: "error" };
  if (!tunnel.executableTrusted) return { key: "trust", tone: "warning" };
  if (tunnel.tunnelId === null) return { key: "notConfigured", tone: "neutral" };
  if (!tunnel.hasRuntimeApiKey && tunnel.phase === "stopped") return { key: "keyMissing", tone: "warning" };
  if (tunnel.phase === "ready") return { key: "ready", tone: "ok" };
  if (tunnel.phase === "starting") return { key: "starting", tone: "warning" };
  if (tunnel.phase === "running") return { key: "connecting", tone: "warning" };
  if (tunnel.phase === "stopping") return { key: "stopping", tone: "warning" };
  return { key: "stopped", tone: "neutral" };
}

/** A tunnel the host is running or trying to run; its configuration is locked meanwhile. */
export function tunnelManaged(state: DesktopRuntimeState): boolean {
  const tunnel = state.secureTunnel;
  return tunnel.desiredRunning || ["starting", "running", "ready", "stopping"].includes(tunnel.phase);
}

export function tunnelConfigured(state: DesktopRuntimeState): boolean {
  return TUNNEL_ID_PATTERN.test(state.secureTunnel.tunnelId ?? "") && state.secureTunnel.hasRuntimeApiKey;
}

export type RowAction = "open-host" | "configure" | "start" | "stop" | null;

export function chatGptAction(state: DesktopRuntimeState): Exclude<RowAction, null> {
  if (state.phase !== "running") return "open-host";
  if (tunnelManaged(state)) return "stop";
  if (!state.secureTunnel.clientAvailable || !tunnelConfigured(state)) return "configure";
  return "start";
}

export function geminiComplete(status: DesktopGeminiConnectionStatus | null): boolean {
  return status?.configuration != null && status.hasOwnerSubject && status.hasIntrospectionAuthorization;
}

export function geminiAction(state: DesktopRuntimeState | null, status: DesktopGeminiConnectionStatus | null): Exclude<RowAction, null> {
  if (state?.phase !== "running") return "open-host";
  if (status?.phase === "listening" || status?.phase === "starting") return "stop";
  return geminiComplete(status) ? "start" : "configure";
}

export function geminiTone(status: DesktopGeminiConnectionStatus | null, hostRunning: boolean): Tone {
  if (status === null || !hostRunning) return "neutral";
  if (status.phase === "error" || status.lastError !== null) return "error";
  if (status.phase === "listening") return "ok";
  return status.phase === "starting" ? "warning" : "neutral";
}

export function runtimeTone(state: DesktopRuntimeState | null): Tone {
  if (state === null) return "neutral";
  if (state.phase === "running") return "ok";
  if (state.phase === "error") return "error";
  return state.phase === "starting" || state.phase === "stopping" ? "warning" : "neutral";
}

export type BandSummary = "connected" | "ready" | "attention" | "runtimeStopped" | "runtimeError" | "connecting" | "notConnected";

/** One summary for the title band. The session total is never attributed to a provider. */
export function bandSummary(state: DesktopRuntimeState | null, gemini: DesktopGeminiConnectionStatus | null): { readonly key: BandSummary; readonly tone: Tone } {
  if (state === null) return { key: "connecting", tone: "neutral" };
  if (state.phase === "error") return { key: "runtimeError", tone: "error" };
  if (state.phase !== "running") return { key: "runtimeStopped", tone: state.phase === "starting" ? "warning" : "neutral" };
  const tunnel = tunnelState(state);
  if (tunnel.tone === "error" || geminiTone(gemini, true) === "error") return { key: "attention", tone: "error" };
  if (state.sessionCount > 0) return { key: "connected", tone: "ok" };
  if (tunnel.key === "ready" || gemini?.phase === "listening") return { key: "ready", tone: "ok" };
  if (tunnel.tone === "warning" && tunnelManaged(state)) return { key: "connecting", tone: "warning" };
  return { key: "notConnected", tone: "neutral" };
}
