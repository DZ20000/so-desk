import { useEffect, useRef, type ReactElement } from "react";
import { useQuery } from "@tanstack/react-query";
import type { DesktopRendererUpdateStatus } from "../../../shared.js";
import { desktopApi } from "../../platform/bridge.js";
import { useFeatureState } from "../../state/feature-state.js";
import { queryClient, queryKeys } from "../../state/query.js";
import { useRuntimeState, runtimeScope, useRuntimeEpoch } from "../../state/runtime-state.js";
import { captureRendererHandoff } from "../../state/handoff.js";
import { RendererUpdateSettlementPoller } from "../../renderer-update-settlement.js";
import { Button, Disclosure, EmptyState, InfoBar, Select, SettingRow, Skeleton } from "../../ui/index.js";
import { rendererActions, rendererCandidateIds, runtimeActions, runtimeCandidateIds } from "./model.js";
import { useSettingsT } from "./messages.js";
import { useSettingAction, SettingsFeedbackBar } from "./feedback.js";

export function RendererUpdates({ active }: { active: boolean }): ReactElement {
  const t = useSettingsT(); const scope = runtimeScope(useRuntimeState()); const epoch = useRuntimeEpoch();
  const [expanded, setExpanded] = useFeatureState("settings:renderer-expanded", false);
  const [selected, setSelected] = useFeatureState("settings:renderer-candidate", "");
  const action = useSettingAction("renderer-update");
  const key = queryKeys.feature(scope, "settings", "renderer-updates", epoch);
  const query = useQuery({ queryKey: key, queryFn: () => desktopApi().getRendererUpdateStatus(), enabled: active && expanded });
  const refresh = useRef(query.refetch); refresh.current = query.refetch;
  const pendingAt = query.data?.pendingActivation?.startedAtUnixMs ?? null;
  useEffect(() => {
    if (!active || !expanded || pendingAt === null) return;
    const poller = new RendererUpdateSettlementPoller(async () => {
      const result = await refresh.current();
      poller.reconcile(result.data !== undefined && result.data.pendingActivation !== null);
    });
    poller.reconcile(true); return () => poller.dispose();
  }, [active, expanded, pendingAt]);
  const status = query.data;
  const ids = status ? rendererCandidateIds(status) : [];
  const release = selected || ids[0] || "";
  const allowed = rendererActions(query.isError ? undefined : status, release);
  type Operation = "install" | "preflight" | "activate" | "rollback";
  const perform = (operation: Operation) => {
    void action.run(async () => {
      const api = desktopApi();
      const fresh = await api.getRendererUpdateStatus();
      if (!rendererActions(fresh, release)[operation]) { queryClient.setQueryData(key, fresh); return t("cancelled"); }
      let result: DesktopRendererUpdateStatus;
      if (operation === "install") result = await api.installRendererUpdate(release);
      else if (operation === "preflight") result = await api.preflightRendererUpdate(release);
      else if (operation === "activate") result = await api.activateRendererUpdate(release, captureRendererHandoff());
      else result = await api.rollbackRendererUpdate(captureRendererHandoff());
      queryClient.setQueryData(key, result);
      return t(operation === "install" ? "installedResult" : operation === "preflight" ? "preflightResult" : operation === "activate" ? "activationResult" : "rollbackResult");
    });
  };
  return <Disclosure title={t("rendererUpdates")} description={t("rendererUpdateHint")} isExpanded={expanded} onExpandedChange={setExpanded}>
    <div className="settings-actions"><Button variant="ghost" icon="sync" busy={query.isFetching} onPress={() => { void query.refetch(); }}>{t("refresh")}</Button></div>
    {query.isError && <InfoBar tone="warning">{t("readFailed")}</InfoBar>}
    {query.isPending ? <Skeleton lines={3} /> : status && <>
      <SettingRow title={t("activeRelease")} control={<span className="settings-value">{status.activeRelease?.releaseId ?? t("builtIn")}</span>} />
      <SettingRow title={t("lastGood")} control={<span className="settings-value">{status.lastKnownGoodRelease?.releaseId ?? t("builtIn")}</span>} />
      <p className="settings-secondary">{t("trustedKeys", { count: status.trustedKeyCount })} · #{status.highestReleaseSequence}</p>
      {!status.enabled && <InfoBar tone="info">{t("disabledUpdates")}</InfoBar>}
      {status.lastFailure && <InfoBar tone="error">{status.lastFailure}</InfoBar>}
      {status.pendingActivation && <InfoBar tone="info" title={t("pendingActivation")}>{status.pendingActivation.releaseId ?? t("builtIn")} · {status.pendingActivation.phase}</InfoBar>}
      {ids.length === 0 ? <EmptyState title={t("noCandidate")} /> : <Select label={t("candidate")} value={release} onChange={setSelected}
        isDisabled={action.locked || status.pendingActivation !== null} options={ids.map(value => ({
          value, label: value, description: [
            status.installedReleases.some(item => item.releaseId === value) ? t("installed") : "",
            status.inboxReleaseIds.includes(value) ? t("inbox") : "",
            status.preflightedReleaseIds.includes(value) ? t("preflighted") : "",
          ].filter(Boolean).join(" · "),
        }))} />}
      <div className="settings-actions">
        {(["install", "preflight", "activate"] as const).map(operation => <Button key={operation} variant={operation === "activate" ? "primary" : "secondary"}
          isDisabled={action.locked || !allowed[operation]} onPress={() => perform(operation)}>{t(operation)}</Button>)}
        <Button variant="danger-ghost" isDisabled={action.locked || !allowed.rollback} onPress={() => perform("rollback")}>{t("rollback")}</Button>
      </div>
    </>}
    <SettingsFeedbackBar active={active && expanded} feedback={action.feedback} />
  </Disclosure>;
}

export function RuntimeUpdates({ active }: { active: boolean }): ReactElement {
  const t = useSettingsT(); const scope = runtimeScope(useRuntimeState()); const epoch = useRuntimeEpoch();
  const [expanded, setExpanded] = useFeatureState("settings:runtime-expanded", false);
  const [selected, setSelected] = useFeatureState("settings:runtime-candidate", "");
  const action = useSettingAction("runtime-update");
  const query = useQuery({ queryKey: queryKeys.feature(scope, "settings", "runtime-candidates", epoch),
    queryFn: () => desktopApi().getRuntimeCandidateUpdateStatus(), enabled: active && expanded });
  const rolling = useQuery({ queryKey: queryKeys.feature(scope, "settings", "runtime-rolling", epoch),
    queryFn: () => desktopApi().getRuntimeRollingStatus(), enabled: active && expanded });
  const ids = query.data ? runtimeCandidateIds(query.data) : [];
  const release = selected || ids[0] || "";
  const allowed = runtimeActions(query.isError ? undefined : query.data, release);
  const refresh = async () => { await Promise.all([query.refetch(), rolling.refetch()]); };
  const perform = (operation: "install" | "activate") => {
    void action.run(async () => {
      const api = desktopApi(); const fresh = await api.getRuntimeCandidateUpdateStatus();
      if (!runtimeActions(fresh, release)[operation]) { await refresh(); return t("cancelled"); }
      if (operation === "install") await api.installRuntimeCandidateUpdate(release);
      else await api.activateRuntimeCandidateUpdate(release);
      await refresh();
      return t(operation === "install" ? "installedResult" : "runtimeActivated");
    });
  };
  return <Disclosure title={t("runtimeUpdates")} description={t("runtimeUpdateHint")} isExpanded={expanded} onExpandedChange={setExpanded}>
    <div className="settings-actions"><Button variant="ghost" icon="sync" busy={query.isFetching || rolling.isFetching} onPress={() => { void refresh(); }}>{t("refresh")}</Button></div>
    {(query.isError || rolling.isError) && <InfoBar tone="warning">{t("readFailed")}</InfoBar>}
    {query.isPending ? <Skeleton lines={3} /> : query.data && <>
      <SettingRow title={t("activeRelease")} control={<span className="settings-value">{query.data.activeReleaseId ?? t("builtIn")}</span>} />
      <p className="settings-secondary">{t("trustedKeys", { count: query.data.trustedKeyCount })} · #{query.data.highestReleaseSequence}</p>
      {!query.data.enabled && <InfoBar tone="info">{t("disabledUpdates")}</InfoBar>}
      {query.data.lastFailure && <InfoBar tone="error">{query.data.lastFailure}</InfoBar>}
      {ids.length === 0 ? <EmptyState title={t("noCandidate")} /> : <Select label={t("candidate")} value={release} onChange={setSelected}
        isDisabled={action.locked || query.data.busy} options={ids.map(value => ({ value, label: value }))} />}
      <div className="settings-actions">
        <Button isDisabled={action.locked || !allowed.install} onPress={() => perform("install")}>{t("install")}</Button>
        <Button variant="primary" busy={action.locked} isDisabled={!allowed.activate} onPress={() => perform("activate")}>{t("activate")}</Button>
      </div>
    </>}
    {rolling.data && <>
      <SettingRow title={t("instance")} control={<code className="settings-code">{rolling.data.active.active.instanceId}</code>} />
      <SettingRow title={t("generation")} control={<span className="settings-value">#{rolling.data.active.generation}</span>} />
      <SettingRow title={t("fence")} control={<code className="settings-code" title={rolling.data.active.fencingTokenSha256 ?? undefined}>{rolling.data.active.fencingTokenSha256 ?? t("none")}</code>} />
      {rolling.data.busy && <InfoBar tone="info">{t("cutoverBusy")}</InfoBar>}
      {rolling.data.disabledReason && <p className="settings-secondary">{rolling.data.disabledReason}</p>}
    </>}
    <SettingsFeedbackBar active={active && expanded} feedback={action.feedback} />
  </Disclosure>;
}
