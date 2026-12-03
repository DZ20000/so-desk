import type { ReactElement } from "react";
import { useQuery } from "@tanstack/react-query";
import type { DesktopPermissionLevel } from "../../../shared.js";
import { desktopApi } from "../../platform/bridge.js";
import { useRuntimeState, runtimeScope, useRuntimeEpoch } from "../../state/runtime-state.js";
import { useFeatureState } from "../../state/feature-state.js";
import { queryKeys } from "../../state/query.js";
import { Button, Disclosure, EmptyState, InfoBar, LevelChip, SearchField, Select, Skeleton } from "../../ui/index.js";
import { formatDateTime } from "../../i18n/index.js";
import { capabilityAuthority, permissionLevel } from "./model.js";
import { useSettingsT } from "./messages.js";

export function CapabilitySettings({ active }: { active: boolean }): ReactElement {
  const state = useRuntimeState(); const epoch = useRuntimeEpoch(); const t = useSettingsT();
  const [search, setSearch] = useFeatureState("settings:capability-search", "");
  const [level, setLevel] = useFeatureState<DesktopPermissionLevel | "all">("settings:capability-level", "all");
  const [expanded, setExpanded] = useFeatureState("settings:manifest-expanded", false);
  const manifest = useQuery({ queryKey: queryKeys.feature(runtimeScope(state), "settings", "manifest", epoch),
    queryFn: () => desktopApi().getManifest(), enabled: active && expanded });
  const all = state?.capabilities ?? [];
  const items = all.filter(value => value.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()) &&
    (level === "all" || capabilityAuthority(value) === level));
  return <>
    <Disclosure title={t("capabilities")} description={t("capabilityCount", { shown: items.length, total: all.length })}>
      <div className="settings-filter">
        <SearchField label={t("searchCapabilities")} value={search} onChange={setSearch} placeholder={t("searchCapabilities")} />
        <Select label={t("permissions")} labelHidden value={level} onChange={setLevel}
          options={[{ value: "all", label: t("allLevels") }, ...(["observe", "workspace", "consequential"] as const).map(value => ({ value, label: permissionLevel(value) + " · " + t(value) }))]} />
      </div>
      <ul className="settings-technical-list">
        {items.map(value => <li key={value} className="settings-tool-row"><code className="settings-code">{value}</code><LevelChip level={permissionLevel(capabilityAuthority(value))} /></li>)}
      </ul>
      {items.length === 0 && <EmptyState title={t("noMatches")} />}
    </Disclosure>
    <Disclosure title={t("manifest")} isExpanded={expanded} onExpandedChange={setExpanded}>
      <div className="settings-actions"><Button variant="ghost" icon="sync" busy={manifest.isFetching}
        onPress={() => { void manifest.refetch(); }}>{t("refresh")}</Button></div>
      {manifest.isError && <InfoBar tone="warning">{t("readFailed")}</InfoBar>}
      {manifest.isPending ? <Skeleton lines={3} /> : manifest.data === null ? <EmptyState title={t("manifestUnavailable")} /> :
        manifest.data && <>
          <p className="settings-secondary">{manifest.data.runtimeVersion} · {formatDateTime(manifest.data.generatedAt)} · {t("toolCount", { count: manifest.data.tools.length })}</p>
          <ul className="settings-technical-list">
            {manifest.data.tools.map(tool => <li className="settings-tool-row settings-tool-detail" key={tool.name}>
              <div className="settings-tool-name"><code className="settings-code">{tool.name}</code><LevelChip level={permissionLevel(tool.permissionLevel)} /></div>
              <p className="settings-secondary">{tool.title} · {tool.version} · {tool.category}</p>
              <p className="settings-secondary">{tool.requiredCapabilities.join(", ")} · {tool.sideEffect} · {tool.approvalMode}</p>
            </li>)}
          </ul>
          <Disclosure title="SHA-256"><code className="settings-code">{manifest.data.digest}</code></Disclosure>
        </>}
    </Disclosure>
  </>;
}
