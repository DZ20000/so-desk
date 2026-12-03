import type { ReactElement } from "react";
import { useQuery } from "@tanstack/react-query";
import { desktopApi } from "../../platform/bridge.js";
import { useFeatureState } from "../../state/feature-state.js";
import { queryKeys } from "../../state/query.js";
import { useRuntimeState, runtimeScope, useRuntimeEpoch } from "../../state/runtime-state.js";
import { Button, Disclosure, EmptyState, InfoBar, ScrollRegion, Skeleton } from "../../ui/index.js";
import { formatDateTime } from "../../i18n/index.js";
import { useSettingsT } from "./messages.js";

function memory(bytes: number | null): string { return bytes === null ? "—" : (bytes / 1024 / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 }) + " MiB"; }
export function ResourceSettings({ active }: { active: boolean }): ReactElement {
  const t = useSettingsT(); const scope = runtimeScope(useRuntimeState()); const epoch = useRuntimeEpoch();
  const [expanded, setExpanded] = useFeatureState("settings:resources-expanded", false);
  const enabled = active && expanded;
  const resource = useQuery({ queryKey: queryKeys.feature(scope, "settings", "resources", epoch),
    queryFn: () => desktopApi().getResourceSnapshot(), enabled });
  const host = useQuery({ queryKey: queryKeys.hostStartup, queryFn: () => desktopApi().getHostStartupState(), enabled });
  const snapshot = resource.data; const availability = host.data?.availability;
  return <Disclosure title={t("hostResources")} description={t("hostResourcesHint")} isExpanded={expanded} onExpandedChange={setExpanded}>
    <div className="settings-actions"><Button variant="ghost" icon="sync" busy={resource.isFetching || host.isFetching}
      onPress={() => { void Promise.all([resource.refetch(), host.refetch()]); }}>{t("refresh")}</Button></div>
    {(resource.isError || host.isError) && <InfoBar tone="warning">{t("readFailed")}</InfoBar>}
    {resource.isPending ? <Skeleton lines={3} /> : snapshot && <>
      <dl className="settings-stats">
        {([
          ["productPrivate", memory(snapshot.totals.productPrivateBytes)], ["shellPrivate", memory(snapshot.totals.shellPrivateBytes)],
          ["runtimePrivate", memory(snapshot.totals.runtimePrivateBytes)], ["servicePrivate", memory(snapshot.totals.servicePrivateBytes)],
          ["workingSet", memory(snapshot.totals.productWorkingSetBytes)], ["processes", String(snapshot.totals.processCount)],
        ] as const).map(([label, value]) => <div className="settings-stat" key={label}><dt>{t(label)}</dt><dd>{value}</dd></div>)}
      </dl>
      <p className="settings-secondary">{t("sampled")} · {formatDateTime(snapshot.capturedAt)}</p>
      <dl className="settings-facts">
        <div className="settings-fact"><dt>{t("launch")}</dt><dd>{snapshot.shellLaunchKind}<br /><code className="settings-code">{snapshot.shellExecutablePath}</code></dd></div>
        <div className="settings-fact"><dt>{t("placement")}</dt><dd>{t(snapshot.runtimePlacement === "sidecar" ? "sidecar" : "embedded")}</dd></div>
      </dl>
      <h3 className="settings-group-title">{t("processes")}</h3>
      <ScrollRegion region="settings-processes" className="settings-table-region">
        <table className="settings-table"><thead><tr>{(["role", "process"] as const).map(value => <th key={value}>{t(value)}</th>)}<th>PID</th><th>{t("privateMemory")}</th><th>{t("workingSet")}</th><th>{t("cpu")}</th></tr></thead>
          <tbody>{snapshot.processes.map(process => <tr key={process.processId}><td>{process.role}</td><td>{process.label}</td><td>{process.processId}</td>
            <td>{memory(process.privateBytes)}</td><td>{memory(process.workingSetBytes)}</td><td>{process.cpuPercent === null ? "—" : process.cpuPercent.toFixed(1) + "%"}</td></tr>)}</tbody>
        </table>
      </ScrollRegion>
    </>}
    {availability && <>
      <h3 className="settings-group-title">{t("availability")}</h3>
      <dl className="settings-stats">
        {([
          ["power", availability.powerSource], ["battery", availability.batteryPercent === null ? "—" : availability.batteryPercent + "%"],
          ["network", availability.networkState], ["lastGap", availability.lastPossibleSuspendAt ? formatDateTime(availability.lastPossibleSuspendAt) : t("none")],
          ["lastRecovery", availability.lastNetworkRecoveryAt ? formatDateTime(availability.lastNetworkRecoveryAt) : t("none")],
          ["events", t(availability.eventStorage === "persistent" ? "persistent" : "memoryOnly")],
        ] as const).map(([label, value]) => <div key={label} className="settings-stat"><dt>{t(label)}</dt><dd>{value}</dd></div>)}
      </dl>
      <p className="settings-secondary">{t("eventsHint")}</p>
      {availability.detail && <p className="settings-secondary">{availability.detail}</p>}
      {availability.recentEvents.length === 0 ? <EmptyState title={t("noEvents")} /> : <ul className="settings-event-list">
        {availability.recentEvents.map((event, index) => <li className="settings-event" key={event.occurredAt + index}>
          <time title={event.occurredAt} dateTime={event.occurredAt}>{formatDateTime(event.occurredAt)}</time>
          <span>{event.kind}</span><p className="settings-secondary">{event.detail}</p>
        </li>)}
      </ul>}
    </>}
  </Disclosure>;
}
