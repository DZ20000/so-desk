import { useQuery } from "@tanstack/react-query";
import type { DesktopGeminiConnectionStatus, DesktopRuntimeState, DesktopSecureTunnelConfigurationInput } from "../../../shared.js";
import { drawerMessages } from "./drawer-messages.js";
import { copyText } from "../../platform/clipboard.js";
import { desktopApi } from "../../platform/bridge.js";
import { notify } from "../../state/notify.js";
import { queryClient, queryKeys, usePollingInterval } from "../../state/query.js";
import { intents } from "../../state/router.js";
import { readRuntimeEpoch, refreshRuntimeState, useRuntimeEpoch } from "../../state/runtime-state.js";
import { useActionLock } from "../../state/feature-state.js";
import { connectionMessages } from "./messages.js";
import { TUNNEL_ID_PATTERN, chatGptAction, geminiAction, tunnelState } from "./model.js";

const t = connectionMessages.t;
const detailOf = (error: unknown): string | undefined => (error instanceof Error ? error.message : undefined);

/** Lock keys shared by every surface that offers the same action, so a second click never replays it. */
export const LOCKS = { chatgpt: "connections:chatgpt", gemini: "connections:gemini", runtime: "connections:runtime" } as const;

/** Separate a host lifecycle's reads so a late response cannot overwrite a restarted host. */
export function geminiStatusKey(epoch: number = readRuntimeEpoch()) { return [...queryKeys.gemini, epoch] as const; }

export function useGeminiStatus(options: { readonly active: boolean; readonly owner?: boolean }) {
  const lock = useActionLock(LOCKS.gemini);
  const epoch = useRuntimeEpoch();
  const interval = usePollingInterval(options.active && options.owner === true && !lock.locked);
  return useQuery<DesktopGeminiConnectionStatus>({
    queryKey: geminiStatusKey(epoch),
    queryFn: () => desktopApi().getGeminiConnection(),
    enabled: options.active && !lock.locked,
    refetchInterval: interval,
  });
}

export async function acceptGeminiStatus(status: DesktopGeminiConnectionStatus, epoch: number = readRuntimeEpoch()): Promise<boolean> {
  if (epoch !== readRuntimeEpoch()) return false;
  const key = geminiStatusKey(epoch);
  await queryClient.cancelQueries({ queryKey: key, exact: true });
  if (epoch !== readRuntimeEpoch()) return false;
  queryClient.setQueryData(key, status);
  return true;
}

/** The row's primary action. Missing prerequisites open the place where they are fixed instead. */
export async function runChatGptPrimary(state: DesktopRuntimeState): Promise<void> {
  const action = chatGptAction(state);
  if (action === "open-host") { intents.openConnection("host"); return; }
  if (action === "configure") { intents.openConnection("chatgpt"); return; }
  if (action === "stop") { await stopChatGpt(); return; }
  try {
    const next = await desktopApi().startSecureTunnel();
    await refreshRuntimeState();
    const failed = next.secureTunnel.phase === "error" || next.secureTunnel.phase === "unavailable";
    notify({
      tone: failed ? "error" : next.secureTunnel.phase === "ready" ? "success" : "info",
      message: next.secureTunnel.phase === "ready" ? t("connections.notice.tunnelReady") : failed ? t("connections.notice.tunnelStartFailed") : t("connections.notice.tunnelPending"),
      detail: next.secureTunnel.errorMessage ?? undefined,
    });
  } catch (error) {
    notify({ tone: "error", message: t("connections.notice.tunnelStartFailed"), detail: detailOf(error) });
  }
}

export async function stopChatGpt(): Promise<void> {
  try {
    const stopped = await desktopApi().stopSecureTunnel();
    await refreshRuntimeState();
    if (stopped.secureTunnel.desiredRunning || !["stopped", "unavailable"].includes(stopped.secureTunnel.phase)) {
      notify({ tone: "warning", message: t("connections.notice.tunnelStopFailed") }); return;
    }
    notify({ tone: "info", message: t("connections.notice.tunnelStopped") });
  } catch (error) {
    notify({ tone: "error", message: t("connections.notice.tunnelStopFailed"), detail: detailOf(error) });
  }
}

export async function refreshChatGpt(): Promise<void> {
  try {
    const next = await desktopApi().refreshSecureTunnel();
    await refreshRuntimeState();
    notify({ tone: "info", message: t("connections.notice.tunnelRefreshed", { state: t(`connections.tunnel.${tunnelState(next).key}`) }) });
  } catch (error) {
    notify({ tone: "error", message: t("connections.notice.refreshFailed"), detail: detailOf(error) });
  }
}

export async function copyTunnelId(state: DesktopRuntimeState): Promise<void> {
  const tunnelId = state.secureTunnel.tunnelId;
  if (tunnelId === null || !TUNNEL_ID_PATTERN.test(tunnelId)) return;
  const copied = await copyText(tunnelId);
  notify(copied ? { tone: "success", message: t("connections.notice.copied") } : { tone: "error", message: t("connections.notice.copyFailed") });
}

export async function runGeminiPrimary(state: DesktopRuntimeState | null, status: DesktopGeminiConnectionStatus | null): Promise<void> {
  const action = geminiAction(state, status);
  if (action === "open-host") { intents.openConnection("host"); return; }
  if (action === "configure") { intents.openConnection("gemini"); return; }
  const epoch = readRuntimeEpoch();
  try {
    const next = action === "start" ? await desktopApi().startGeminiConnection() : await desktopApi().stopGeminiConnection();
    if (!await acceptGeminiStatus(next, epoch)) {
      notify({ tone: "warning", message: t("connections.notice.lifecycleChanged") }); return;
    }
    if ((action === "start" && next.phase !== "listening") || (action === "stop" && ["listening", "starting", "error"].includes(next.phase))) notify({ tone: "error", message: next.lastError ?? t(action === "start" ? "connections.notice.geminiNotStarted" : "connections.notice.geminiNotStopped") });
    else notify({ tone: "info", message: action === "start" ? t("connections.notice.geminiStarted") : t("connections.notice.geminiStopped") });
  } catch (error) {
    notify({ tone: "error", message: t("connections.notice.geminiFailed"), detail: detailOf(error) });
  }
}

export async function refreshGemini(): Promise<void> {
  const epoch = readRuntimeEpoch();
  try {
    await acceptGeminiStatus(await desktopApi().getGeminiConnection(), epoch);
  } catch (error) {
    notify({ tone: "error", message: t("connections.notice.refreshFailed"), detail: detailOf(error) });
  }
}

export async function copyGeminiUrl(status: DesktopGeminiConnectionStatus | null): Promise<void> {
  const url = status?.configuration?.publicMcpUrl;
  if (url === undefined || url.length === 0) return;
  const copied = await copyText(url);
  notify(copied ? { tone: "success", message: t("connections.notice.copied") } : { tone: "error", message: t("connections.notice.copyFailed") });
}

export async function runRuntime(operation: "start" | "stop" | "refresh"): Promise<void> {
  try {
    const api = desktopApi();
    await (operation === "start" ? api.start() : operation === "stop" ? api.stop() : api.refresh());
    await refreshRuntimeState();
  } catch (error) {
    notify({ tone: "error", message: t("connections.notice.runtimeFailed"), detail: detailOf(error) });
  }
}

/** Applies one explicit tunnel configuration change and reports the actual result. */
export async function configureTunnel(input: DesktopSecureTunnelConfigurationInput): Promise<DesktopRuntimeState | null> {
  const epoch = readRuntimeEpoch();
  try {
    const next = await desktopApi().configureSecureTunnel(input);
    await refreshRuntimeState();
    const tunnel = next.secureTunnel;
    const matched = epoch === readRuntimeEpoch() && tunnel.tunnelId === input.tunnelId &&
      (input.clearRuntimeApiKey !== true || !tunnel.hasRuntimeApiKey) &&
      (!input.runtimeApiKey || tunnel.hasRuntimeApiKey) &&
      (input.clearControlPlaneProxy !== true || !tunnel.controlPlaneProxyConfigured) &&
      (!input.controlPlaneProxyUrl || tunnel.controlPlaneProxyConfigured) &&
      (input.clearControlPlaneBackupProxy !== true || !tunnel.controlPlaneBackupProxyConfigured) &&
      (!input.controlPlaneBackupProxyUrl || tunnel.controlPlaneBackupProxyConfigured) &&
      (input.controlPlaneDirectFallbackEnabled === undefined || tunnel.controlPlaneDirectFallbackEnabled === input.controlPlaneDirectFallbackEnabled);
    if (!matched) { notify({ tone: "warning", message: drawerMessages.t("connections.chatgptDrawer.operationFailed") }); return null; }
    return next;
  } catch (error) {
    notify({ tone: "error", message: drawerMessages.t("connections.chatgptDrawer.operationFailed"), detail: detailOf(error) });
    return null;
  }
}

/** Opens the system folder picker; cancelling leaves the workspace unchanged. */
export async function chooseWorkspace(): Promise<void> {
  try {
    await desktopApi().chooseWorkspace();
    await refreshRuntimeState();
  } catch (error) {
    notify({ tone: "error", message: t("connections.workspace.chooseFailed"), detail: detailOf(error) });
  }
}
