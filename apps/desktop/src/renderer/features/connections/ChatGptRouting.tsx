import { useState, type ReactElement } from "react";
import type { DesktopRuntimeState } from "../../../shared.js";
import type { useActionLock } from "../../state/feature-state.js";
import { notify } from "../../state/notify.js";
import { Button, Disclosure, SettingRow, Switch, TextField } from "../../ui/index.js";
import { configureTunnel } from "./actions.js";
import { useDrawerT } from "./drawer-messages.js";

type DrawerT = ReturnType<typeof useDrawerT>;
type Tunnel = DesktopRuntimeState["secureTunnel"];

function storageLine(storage: Tunnel["controlPlaneProxyStorage"], display: string | null, t: DrawerT): string {
  if (storage === "windows-protected") return t("connections.chatgptDrawer.proxySaved", { display: display ?? "" });
  if (storage === "memory-only") return t("connections.chatgptDrawer.proxyMemory", { display: display ?? "" });
  return t("connections.chatgptDrawer.proxyNone");
}

function routeSummary(tunnel: Tunnel, t: DrawerT): string {
  const routing = tunnel.controlPlaneRouting;
  if (routing.lifecycle === "circuit-open" || routing.lifecycle === "needs-attention") return t(`connections.chatgptDrawer.route.${routing.lifecycle}`);
  if (!routing.enabled) return t("connections.chatgptDrawer.route.single");
  if (routing.activeRoute === null) return t("connections.chatgptDrawer.route.waiting");
  return t("connections.chatgptDrawer.route.active", { route: routing.activeRouteDisplay ?? routing.activeRoute });
}

/** Primary and backup control-plane proxies and direct fallback, each applied by an explicit action. */
export function ChatGptRouting(props: {
  readonly state: DesktopRuntimeState;
  readonly locked: boolean;
  readonly tunnelId: string | null;
  readonly lock: ReturnType<typeof useActionLock>;
}): ReactElement {
  const t = useDrawerT();
  const { state, locked, tunnelId, lock } = props;
  const tunnel = state.secureTunnel;
  const [proxy, setProxy] = useState("");
  const [backup, setBackup] = useState("");
  const requireTunnelId = (): string | null => {
    if (tunnelId === null) notify({ tone: "warning", message: t("connections.chatgptDrawer.fixTunnelId") });
    return tunnelId;
  };
  const primaryDraft = proxy.trim();
  const withPrimary = primaryDraft.length === 0 ? {} : { controlPlaneProxyUrl: primaryDraft };

  const saveProxy = () => lock.run(async () => {
    if (primaryDraft.length === 0) { notify({ tone: "warning", message: t("connections.chatgptDrawer.proxyEmpty") }); return; }
    const id = requireTunnelId();
    if (id === null) return;
    const next = await configureTunnel({ tunnelId: id, controlPlaneProxyUrl: primaryDraft });
    if (next === null) return;
    setProxy("");
    const memory = next.secureTunnel.controlPlaneProxyStorage === "memory-only";
    notify({ tone: memory ? "warning" : "success", message: memory ? t("connections.chatgptDrawer.proxySession") : t("connections.chatgptDrawer.proxyStored") });
  });
  const saveBackup = () => lock.run(async () => {
    const value = backup.trim();
    if (value.length === 0) { notify({ tone: "warning", message: t("connections.chatgptDrawer.proxyEmpty") }); return; }
    if (primaryDraft.length === 0 && !tunnel.controlPlaneProxyConfigured) { notify({ tone: "warning", message: t("connections.chatgptDrawer.backupNeedsPrimary") }); return; }
    const id = requireTunnelId();
    if (id === null) return;
    const next = await configureTunnel({ tunnelId: id, ...withPrimary, controlPlaneBackupProxyUrl: value });
    if (next === null) return;
    setBackup("");
    setProxy("");
    const memory = next.secureTunnel.controlPlaneBackupProxyStorage === "memory-only";
    notify({ tone: memory ? "warning" : "success", message: memory ? t("connections.chatgptDrawer.proxySession") : t("connections.chatgptDrawer.proxyStored") });
  });
  const forget = (which: "primary" | "backup") => lock.run(async () => {
    const next = await configureTunnel(which === "primary"
      ? { tunnelId: tunnel.tunnelId, clearControlPlaneProxy: true }
      : { tunnelId: tunnel.tunnelId, clearControlPlaneBackupProxy: true });
    if (next === null) return;
    if (which === "primary") setProxy(""); else setBackup("");
    notify({ tone: "info", message: t("connections.chatgptDrawer.proxyForgotten") });
  });
  const setDirect = (enabled: boolean) => lock.run(async () => {
    if (enabled && primaryDraft.length === 0 && !tunnel.controlPlaneProxyConfigured) {
      notify({ tone: "warning", message: t("connections.chatgptDrawer.directNeedsPrimary") });
      return;
    }
    const id = requireTunnelId();
    if (id === null) return;
    const next = await configureTunnel({ tunnelId: id, ...withPrimary, controlPlaneDirectFallbackEnabled: enabled });
    if (next === null) return;
    setProxy("");
    notify({ tone: "info", message: t("connections.chatgptDrawer.directChanged") });
  });

  return (
    <Disclosure title={t("connections.chatgptDrawer.routing")} description={routeSummary(tunnel, t)}>
      <div className="connections-drawer-section">
        <SettingRow title={t("connections.chatgptDrawer.proxy")} description={storageLine(tunnel.controlPlaneProxyStorage, tunnel.controlPlaneProxyDisplay, t)}>
          <div className="connections-inline-field">
            <TextField label={t("connections.chatgptDrawer.proxy")} labelHidden value={proxy} onChange={setProxy} placeholder="http://proxy:port" mono isDisabled={locked} autoComplete="off" />
            <Button size="sm" onPress={() => { void saveProxy(); }} isDisabled={locked}>{t("connections.chatgptDrawer.save")}</Button>
            <Button size="sm" variant="danger-ghost" onPress={() => { void forget("primary"); }} isDisabled={locked || !tunnel.controlPlaneProxyConfigured}>{t("connections.chatgptDrawer.forget")}</Button>
          </div>
        </SettingRow>
        <SettingRow
          title={t("connections.chatgptDrawer.backup")}
          description={tunnel.controlPlaneProxyConfigured ? storageLine(tunnel.controlPlaneBackupProxyStorage, tunnel.controlPlaneBackupProxyDisplay, t) : t("connections.chatgptDrawer.backupNeedsPrimary")}
        >
          <div className="connections-inline-field">
            <TextField label={t("connections.chatgptDrawer.backup")} labelHidden value={backup} onChange={setBackup} placeholder="http://backup:port" mono isDisabled={locked || !tunnel.controlPlaneProxyConfigured} autoComplete="off" />
            <Button size="sm" onPress={() => { void saveBackup(); }} isDisabled={locked || !tunnel.controlPlaneProxyConfigured}>{t("connections.chatgptDrawer.save")}</Button>
            <Button size="sm" variant="danger-ghost" onPress={() => { void forget("backup"); }} isDisabled={locked || !tunnel.controlPlaneBackupProxyConfigured}>{t("connections.chatgptDrawer.forget")}</Button>
          </div>
        </SettingRow>
        <SettingRow
          title={t("connections.chatgptDrawer.direct")}
          description={t("connections.chatgptDrawer.directHint")}
          control={<Switch label={t("connections.chatgptDrawer.direct")} isSelected={tunnel.controlPlaneDirectFallbackEnabled} onChange={(value) => { void setDirect(value); }} isDisabled={locked || !tunnel.controlPlaneProxyConfigured} aria-label={t("connections.chatgptDrawer.direct")} />}
        />
        {tunnel.controlPlaneRouting.routeOrder.length === 0 ? null : (
          <ul className="connections-routes">
            {tunnel.controlPlaneRouting.routeOrder.map((id) => {
              const route = tunnel.controlPlaneRouting.routes[id];
              return (
                <li key={id} className="connections-route" data-active={tunnel.controlPlaneRouting.activeRoute === id} data-status={route.status}>
                  <span className="sv-mono sv-truncate">{route.display}</span>
                  <span className="connections-muted">{t(`connections.chatgptDrawer.routeStatus.${route.status}`)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Disclosure>
  );
}
