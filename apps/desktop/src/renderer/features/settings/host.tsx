import type { ReactElement } from "react";
import { useQuery } from "@tanstack/react-query";
import type { DesktopRuntimeState } from "../../../shared.js";
import { desktopApi } from "../../platform/bridge.js";
import { useRuntimeState, refreshRuntimeState } from "../../state/runtime-state.js";
import { queryClient, queryKeys, usePollingInterval } from "../../state/query.js";
import { intents } from "../../state/router.js";
import { Button, Disclosure, InfoBar, SettingGroup, SettingRow, Switch, Skeleton } from "../../ui/index.js";
import { formatDateTime } from "../../i18n/index.js";
import { useSettingAction, SettingsFeedbackBar } from "./feedback.js";
import { applyWorkspaceRestore, enableUnattendedHost } from "./actions.js";
import { permissionScope } from "./model.js";
import { useSettingsT } from "./messages.js";

export function HostSettings({ active, workspaceId }: { active: boolean; workspaceId: string | null }): ReactElement {
  const t = useSettingsT(); const state = useRuntimeState(); const action = useSettingAction("host");
  const startup = useQuery({ queryKey: queryKeys.hostStartup, queryFn: () => desktopApi().getHostStartupState(), enabled: active,
    refetchInterval: usePollingInterval(active) });
  const scope = permissionScope(state, workspaceId);
  const runRuntime = (operation: () => Promise<DesktopRuntimeState>, success?: (value: DesktopRuntimeState) => boolean) => {
    void action.run(async () => {
      const next = await operation();
      await refreshRuntimeState();
      return t(success === undefined || success(next) ? "updated" : "cancelled");
    });
  };
  const toggleTunnel = (patch: { autoStart?: boolean; autoReconnect?: boolean }) => {
    if (state === null) return;
    const next = { autoStart: patch.autoStart ?? state.secureTunnel.autoStart, autoReconnect: patch.autoReconnect ?? state.secureTunnel.autoReconnect };
    runRuntime(() => desktopApi().setSecureTunnelAutomation(next),
      value => value.secureTunnel.autoStart === next.autoStart && value.secureTunnel.autoReconnect === next.autoReconnect);
  };
  const host = startup.data;
  return <SettingGroup title={t("startup")}>
    {startup.isPending && <Skeleton lines={2} />}
    {startup.isError && <InfoBar tone="warning">{t("readFailed")}</InfoBar>}
    <SettingRow title={t("launchLogin")} description={t("launchLoginHint")} control={<Switch labelHidden label={t("launchLogin")}
      isSelected={host?.enabled === true} isDisabled={action.locked || host?.supported !== true}
      onChange={enabled => { void action.run(async () => { const value = await desktopApi().setLaunchAtLogin(enabled);
        await queryClient.cancelQueries({ queryKey: queryKeys.hostStartup });
        queryClient.setQueryData(queryKeys.hostStartup, value); return t(value.enabled === enabled ? "updated" : "cancelled"); }); }} />} />
    <SettingRow title={t("gatewayStart")} description={t("gatewayStartHint")} control={<Switch labelHidden label={t("gatewayStart")}
      isSelected={state?.autoStart === true} isDisabled={action.locked || state === null}
      onChange={enabled => runRuntime(() => desktopApi().setAutoStart(enabled), value => value.autoStart === enabled)} />} />
    <SettingRow title={t("restoreWorkspace")} description={scope?.root ?? t("noWorkspace")} control={<Switch labelHidden label={t("restoreWorkspace")}
      isSelected={scope?.unattended === true} isDisabled={action.locked || scope === null}
      onChange={enabled => { if (scope !== null) runRuntime(() => applyWorkspaceRestore(desktopApi(), scope, enabled),
        value => permissionScope(value, scope.workspaceId)?.unattended === enabled); }} />} />
    <SettingsFeedbackBar active={active} feedback={action.feedback} />
    <Disclosure title={t("hostDetails")} description={t("hostDetailsHint")}>
      <SettingRow title={t("enableHost")} description={t("enableHostHint")} control={<Button isDisabled={action.locked || scope === null || host?.supported !== true}
        onPress={() => { if (scope !== null) void action.run(async () => {
          const result = await enableUnattendedHost(desktopApi(), scope);
          await refreshRuntimeState(); await startup.refetch();
          return result.autoStart && permissionScope(result, scope.workspaceId)?.unattended ? t("hostSetupResult") : t("cancelled");
        }); }}>{t("enableHost")}</Button>} />
      <SettingRow title={t("tunnelStart")} description={t("tunnelHint")} control={<Switch labelHidden label={t("tunnelStart")}
        isSelected={state?.secureTunnel.autoStart === true} isDisabled={action.locked || state === null} onChange={autoStart => toggleTunnel({ autoStart })} />} />
      <SettingRow title={t("tunnelReconnect")} control={<Switch labelHidden label={t("tunnelReconnect")}
        isSelected={state?.secureTunnel.autoReconnect === true} isDisabled={action.locked || state === null} onChange={autoReconnect => toggleTunnel({ autoReconnect })} />} />
      <SettingRow title={t("guardian")} description={host?.guardian.lastIncident?.reason ?? t("guardianHint")}
        control={<span className="settings-value">{t(host?.guardian.circuitOpen ? "circuitOpen" : host?.guardian.available && host.guardian.closeToTray ? "protected" : "unavailable")}</span>} />
      <SettingRow title={t("availability")} description={host?.availability.detail ?? undefined}
        control={<span className="settings-value">{host?.availability.sampledAt ? formatDateTime(host.availability.sampledAt) : t("notSampled")}</span>} />
      {host?.warning && <InfoBar tone="warning">{host.warning}</InfoBar>}
      <div className="settings-actions">
        <Button variant="ghost" icon="settings" onPress={() => intents.openConnection("host")}>{t("reviewConnections")}</Button>
        <Button variant="ghost" icon="sync" busy={startup.isFetching} onPress={() => { void startup.refetch(); }}>{t("refresh")}</Button>
      </div>
    </Disclosure>
  </SettingGroup>;
}
