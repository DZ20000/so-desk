import { useState, type ReactElement } from "react";
import { formatDateTime } from "../../i18n/index.js";
import { desktopApi } from "../../platform/bridge.js";
import { copyText } from "../../platform/clipboard.js";
import { useActionLock } from "../../state/feature-state.js";
import { notify } from "../../state/notify.js";
import { intents } from "../../state/router.js";
import { readRuntimeEpoch, refreshRuntimeState, useRuntimeState } from "../../state/runtime-state.js";
import { Button, Disclosure, Drawer, InfoBar, SettingGroup, SettingRow, StatusGlyph, TextField } from "../../ui/index.js";
import { LOCKS, chooseWorkspace, runRuntime } from "./actions.js";
import { useConnectionsT } from "./messages.js";
import { runtimeTone, toneGlyph } from "./model.js";

function bridgeUrl(value: string): string {
  const url = new URL(value.trim());
  if (url.protocol !== "https:" || ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname.toLowerCase()) ||
      url.username || url.password || url.search || url.hash || !url.pathname.endsWith("/mcp")) throw new Error("Invalid bridge endpoint");
  return url.toString();
}

/** Host controls keep credentials inside the existing native clipboard operation. */
export function HostDrawer({ onClose }: { readonly onClose: () => void }): ReactElement {
  const t = useConnectionsT(); const state = useRuntimeState(); const lock = useActionLock(LOCKS.runtime);
  const [bridge, setBridge] = useState(state?.webBridgeUrl ?? "");
  const [feedback, setFeedback] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const saveBridge = (clear: boolean) => lock.run(async () => {
    setFeedback(null);
    const epoch = readRuntimeEpoch();
    try {
      const desired = clear ? null : bridgeUrl(bridge);
      const next = await desktopApi().setWebBridgeUrl(desired);
      await refreshRuntimeState();
      if (epoch !== readRuntimeEpoch() || next.webBridgeUrl !== desired) throw new Error("Bridge result did not match");
      setBridge(next.webBridgeUrl ?? "");
      setFeedback({ tone: "success", text: t(clear ? "connections.host.bridgeCleared" : "connections.host.bridgeSaved") });
    } catch { setFeedback({ tone: "error", text: t("connections.host.bridgeFailed") }); }
  });
  const copyBundle = () => lock.run(async () => {
    try {
      const receipt = await desktopApi().copyConnectionBundle();
      notify({ tone: "success", message: t("connections.host.bundleCopied", {
        target: t(`connections.host.bundleTarget.${receipt.target}`), time: formatDateTime(receipt.clipboardClearsAt),
      }) });
    } catch { notify({ tone: "error", message: t("connections.host.bundleFailed") }); }
  });
  // Endpoint copy never needs the credential-bearing bundle.
  const copyHostEndpoint = async () => {
    if (!state?.endpoint) return;
    const copied = await copyText(state.endpoint);
    notify({ tone: copied ? "success" : "error", message: t(copied ? "connections.notice.copied" : "connections.notice.copyFailed") });
  };
  const transition = state?.phase === "starting" || state?.phase === "stopping";
  return <Drawer title={t("connections.host.title")} isOpen className="connections-drawer" data-testid="host-drawer"
    closeButtonTestId="host-close" isDismissable={!lock.locked} onOpenChange={open => { if (!open && !lock.locked) onClose(); }}
    footer={<Button variant="ghost" isDisabled={lock.locked} onPress={onClose}>{t("connections.host.close")}</Button>}>
    {state === null ? <InfoBar tone="info">{t("connections.checking")}</InfoBar> : <>
      <div className="connections-host-status">
        <div className="connections-drawer-status"><StatusGlyph kind={toneGlyph(runtimeTone(state))} /><span>{t(`connections.phase.${state.phase}`)}</span></div>
        <Button size="sm" variant="primary" busy={lock.locked} isDisabled={transition} data-testid="host-primary"
          onPress={() => { void lock.run(() => runRuntime(state.phase === "running" ? "stop" : "start")); }}>
          {t(state.phase === "running" ? "connections.action.stop" : "connections.action.start")}
        </Button>
        <Button size="sm" icon="sync" variant="ghost" isDisabled={lock.locked} onPress={() => { void lock.run(() => runRuntime("refresh")); }}>{t("connections.action.refresh")}</Button>
      </div>
      {state.errorMessage !== null && <InfoBar tone="error">{state.errorMessage}</InfoBar>}
      <SettingGroup title={t("connections.runtime")}>
        <SettingRow title={t("connections.host.version")} control={<span className="connections-value">{state.runtimeVersion}</span>} />
        <SettingRow title={t("connections.host.endpoint")} description={state.endpoint ?? "—"}
          control={<Button size="sm" icon="copy" isDisabled={!state.endpoint} onPress={() => { void copyHostEndpoint(); }}>{t("connections.host.copyEndpoint")}</Button>} />
        <SettingRow title={t("connections.host.tools")} control={<span>{state.toolCount}</span>} />
        <SettingRow title={t("connections.sessions", { count: state.sessionCount })} description={t("connections.sessionsNote")} />
        <SettingRow title={t("connections.host.credential")} control={<span>{state.credentialGeneration}</span>} />
        <Disclosure title={t("connections.host.capabilities")}>
          <div className="connections-capabilities">{state.capabilities.map(capability => <code key={capability}>{capability}</code>)}</div>
          <SettingRow title={t("connections.host.manifest")} control={<code className="connections-value">{state.manifestDigest ?? "—"}</code>} />
        </Disclosure>
      </SettingGroup>
      <SettingGroup title={t("connections.workspace.title")}>
        <SettingRow title={t("connections.host.root")} description={state.workspaceRoot ?? t("connections.workspace.none")}
          control={<Button size="sm" onPress={() => { onClose(); intents.openSettings("security", state.activeDesktopWorkspace?.id ?? null); }}>{t("connections.workspace.manage")}</Button>} />
        <Button size="sm" isDisabled={lock.locked} onPress={() => { void lock.run(chooseWorkspace); }}>{t("connections.workspace.choose")}</Button>
      </SettingGroup>
      <SettingGroup title={t("connections.host.bridge")}>
        <TextField label={t("connections.host.bridgeUrl")} type="url" value={bridge} autoComplete="off"
          description={t("connections.host.bridgeHint")} data-testid="host-bridge-url" isDisabled={lock.locked}
          onChange={value => { setBridge(value); setFeedback(null); }} />
        <div className="connections-inline-actions">
          <Button size="sm" isDisabled={lock.locked || bridge.trim() === (state.webBridgeUrl ?? "") || bridge.trim().length === 0}
            data-testid="host-bridge-save" onPress={() => { void saveBridge(false); }}>{t("connections.host.bridgeSave")}</Button>
          <Button size="sm" variant="ghost" isDisabled={lock.locked || state.webBridgeUrl === null}
            data-testid="host-bridge-clear" onPress={() => { void saveBridge(true); }}>{t("connections.host.bridgeClear")}</Button>
        </div>
        {feedback && <InfoBar tone={feedback.tone} data-testid="host-bridge-feedback">{feedback.text}</InfoBar>}
      </SettingGroup>
      <SettingGroup title={t("connections.host.bundle")}>
        <p className="connections-muted">{t("connections.host.bundleNote")}</p>
        <Button size="sm" icon="copy" isDisabled={lock.locked || state.phase !== "running"} data-testid="host-copy-bundle"
          onPress={() => { void copyBundle(); }}>{t("connections.host.bundleCopy")}</Button>
      </SettingGroup>
    </>}
  </Drawer>;
}
