import { useState, type ReactElement } from "react";
import type { DesktopRuntimeState } from "../../../shared.js";
import { formatDateTime } from "../../i18n/index.js";
import { desktopApi } from "../../platform/bridge.js";
import { useActionLock } from "../../state/feature-state.js";
import { notify } from "../../state/notify.js";
import { intents } from "../../state/router.js";
import { refreshRuntimeState, useRuntimeState } from "../../state/runtime-state.js";
import { Button, Drawer, InfoBar, SettingGroup, SettingRow, StatusGlyph, TextField } from "../../ui/index.js";
import { LOCKS, configureTunnel, stopChatGpt } from "./actions.js";
import { ChatGptRouting } from "./ChatGptRouting.js";
import { useDrawerT } from "./drawer-messages.js";
import { useConnectionsT } from "./messages.js";
import { TUNNEL_ID_PATTERN, toneGlyph, tunnelManaged, tunnelState } from "./model.js";

type DrawerT = ReturnType<typeof useDrawerT>;

function keyStatus(state: DesktopRuntimeState, t: DrawerT): string {
  const { hasRuntimeApiKey, runtimeApiKeyStorage } = state.secureTunnel;
  if (!hasRuntimeApiKey) return t("connections.chatgptDrawer.keyNone");
  return runtimeApiKeyStorage === "memory-only" ? t("connections.chatgptDrawer.keyMemory") : t("connections.chatgptDrawer.keyWindows");
}

/** Mounted only while open, so Cancel or Escape discards every unsaved field. */
export function ChatGptDrawer({ onClose }: { readonly onClose: () => void }): ReactElement {
  const t = useDrawerT();
  const tc = useConnectionsT();
  const state = useRuntimeState();
  const startLock = useActionLock(LOCKS.chatgpt);
  const configLock = useActionLock(LOCKS.chatgpt);
  const [tunnelId, setTunnelId] = useState(state?.secureTunnel.tunnelId ?? "");
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (state === null) {
    return <Drawer title={t("connections.chatgptDrawer.title")} isOpen onOpenChange={(open) => { if (!open) onClose(); }} data-testid="chatgpt-drawer" closeButtonTestId="chatgpt-close" className="connections-drawer"><InfoBar tone="info">{tc("connections.checking")}</InfoBar></Drawer>;
  }
  const tunnel = state.secureTunnel;
  const locked = tunnelManaged(state);
  const display = tunnelState(state);
  const busy = startLock.locked || configLock.locked;
  const idValid = TUNNEL_ID_PATTERN.test(tunnelId.trim());
  /** The ID the routing controls may use: a valid draft, otherwise the saved one. */
  const effectiveTunnelId = tunnelId.trim().length === 0 ? tunnel.tunnelId : idValid ? tunnelId.trim() : null;

  const chooseConnector = () => configLock.run(async () => {
    try {
      const previous = tunnel.executablePath;
      const next = await desktopApi().chooseSecureTunnelExecutable();
      await refreshRuntimeState();
      const chosen = next.secureTunnel.executablePath !== null && next.secureTunnel.executablePath !== previous;
      notify({ tone: "info", message: chosen ? t("connections.chatgptDrawer.chosen") : t("connections.chatgptDrawer.chooseCancelled") });
    } catch (failure) {
      notify({ tone: "error", message: t("connections.chatgptDrawer.chooseFailed"), detail: failure instanceof Error ? failure.message : undefined });
    }
  });
  const forgetKey = () => configLock.run(async () => {
    const next = await configureTunnel({ tunnelId: tunnel.tunnelId, clearRuntimeApiKey: true });
    if (next !== null) { setApiKey(""); notify({ tone: "info", message: t("connections.chatgptDrawer.keyForgotten") }); }
  });
  /** Same prerequisites as before: running host, connector, a real Tunnel ID and a runtime key. */
  const saveAndStart = () => startLock.run(async () => {
    setError(null);
    if (state.phase !== "running") { intents.openConnection("host"); return; }
    if (!tunnel.clientAvailable) { setError(t("connections.chatgptDrawer.connectorNone")); return; }
    if (!idValid) { setError(t("connections.chatgptDrawer.tunnelIdInvalid")); return; }
    const key = apiKey.trim();
    if (key.length === 0 && !tunnel.hasRuntimeApiKey) { setError(t("connections.chatgptDrawer.keyRequired")); return; }
    const configured = await configureTunnel({
      tunnelId: tunnelId.trim(),
      ...(key.length === 0 ? {} : { runtimeApiKey: key }),
      controlPlaneDirectFallbackEnabled: tunnel.controlPlaneDirectFallbackEnabled,
    });
    if (configured === null) { setError(t("connections.chatgptDrawer.operationFailed")); return; }
    if (configured.phase !== "running" || configured.secureTunnel.tunnelId !== tunnelId.trim() || !configured.secureTunnel.hasRuntimeApiKey) {
      setError(t("connections.chatgptDrawer.operationFailed")); return;
    }
    setApiKey("");
    try {
      const next = await desktopApi().startSecureTunnel();
      await refreshRuntimeState();
      const failed = next.secureTunnel.phase === "error" || next.secureTunnel.phase === "unavailable";
      notify({
        tone: failed ? "error" : next.secureTunnel.phase === "ready" ? "success" : "info",
        message: next.secureTunnel.phase === "ready" ? tc("connections.notice.tunnelReady") : failed ? tc("connections.notice.tunnelStartFailed") : tc("connections.notice.tunnelPending"),
        detail: next.secureTunnel.errorMessage ?? undefined,
      });
    } catch (failure) {
      notify({ tone: "error", message: tc("connections.notice.tunnelStartFailed"), detail: failure instanceof Error ? failure.message : undefined });
    }
  });

  const footer = (
    <>
      <Button variant="ghost" onPress={onClose} isDisabled={busy} data-testid="chatgpt-cancel">{t("connections.chatgptDrawer.cancel")}</Button>
      {locked
        ? <Button variant="primary" busy={startLock.locked} onPress={() => { void startLock.run(stopChatGpt); }} data-testid="chatgpt-stop">{t("connections.chatgptDrawer.stop")}</Button>
        : <Button variant="primary" busy={startLock.locked} isDisabled={configLock.locked} onPress={() => { void saveAndStart(); }} data-testid="chatgpt-save-start">{t("connections.chatgptDrawer.saveStart")}</Button>}
    </>
  );

  return (
    <Drawer title={t("connections.chatgptDrawer.title")} isOpen onOpenChange={(open) => { if (!open) onClose(); }} steps={t("connections.chatgptDrawer.steps")} isDismissable={!busy} footer={footer} data-testid="chatgpt-drawer" closeButtonTestId="chatgpt-close" className="connections-drawer">
      <div className="connections-drawer-status" role="status">
        <StatusGlyph kind={toneGlyph(display.tone)} />
        <span>{state.phase === "running" ? tc(`connections.tunnel.${display.key}`) : tc("connections.hostOffline")}</span>
        {tunnel.lastReadyAt === null ? null : <span className="connections-muted">{t("connections.chatgptDrawer.lastReady", { time: formatDateTime(tunnel.lastReadyAt) })}</span>}
      </div>
      {tunnel.errorMessage === null && tunnel.failureDiagnostic === null ? null : (
        <InfoBar tone="error" title={tunnel.failureDiagnostic?.summary}>{tunnel.errorMessage ?? tunnel.failureDiagnostic?.detail}</InfoBar>
      )}
      {error === null ? null : <InfoBar tone="error" data-testid="chatgpt-error">{error}</InfoBar>}
      {locked ? <InfoBar tone="info">{t("connections.chatgptDrawer.locked")}</InfoBar> : null}
      <SettingGroup>
        <SettingRow
          title={t("connections.chatgptDrawer.connector")}
          description={tunnel.executablePath ?? t("connections.chatgptDrawer.connectorNone")}
          control={<Button size="sm" onPress={() => { void chooseConnector(); }} isDisabled={locked || busy}>{t("connections.chatgptDrawer.choose")}</Button>}
        >
          {tunnel.executableSha256 === null ? null : (
            <p className="connections-mono-line"><span className="sv-mono">SHA-256 {tunnel.executableSha256}</span> · {tunnel.executableTrusted ? t("connections.chatgptDrawer.trusted") : t("connections.chatgptDrawer.untrusted")}</p>
          )}
        </SettingRow>
      </SettingGroup>
      <TextField
        label={t("connections.chatgptDrawer.tunnelId")} value={tunnelId} onChange={setTunnelId} mono
        description={t("connections.chatgptDrawer.tunnelIdHint")} placeholder="tunnel_…" isDisabled={locked || busy}
        errorMessage={tunnelId.trim().length > 0 && !idValid ? t("connections.chatgptDrawer.tunnelIdInvalid") : undefined}
        data-testid="chatgpt-tunnel-id" autoComplete="off"
      />
      <TextField
        label={t("connections.chatgptDrawer.key")} type="password" value={apiKey} onChange={setApiKey}
        description={keyStatus(state, t)} isDisabled={locked || busy} autoComplete="off" data-testid="chatgpt-api-key"
      />
      {tunnel.hasRuntimeApiKey ? (
        <div><Button size="sm" variant="danger-ghost" onPress={() => { void forgetKey(); }} isDisabled={locked || busy}>{t("connections.chatgptDrawer.forgetKey")}</Button></div>
      ) : null}
      <ChatGptRouting state={state} locked={locked || busy} tunnelId={effectiveTunnelId} lock={configLock} />
    </Drawer>
  );
}
