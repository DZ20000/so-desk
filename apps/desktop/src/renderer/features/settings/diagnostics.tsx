import type { ReactElement } from "react";
import type { UiSettings } from "../../interface-preferences.js";
import { useUiSettings } from "../../state/ui-settings.js";
import { useRuntimeState, runtimeScope, refreshRuntimeState } from "../../state/runtime-state.js";
import { useFeatureState } from "../../state/feature-state.js";
import { queryClient, queryKeys } from "../../state/query.js";
import { intents } from "../../state/router.js";
import { Button, Dialog, Select, SettingGroup, SettingRow } from "../../ui/index.js";
import { ResourceSettings } from "./resources.js";
import { RendererUpdates, RuntimeUpdates } from "./updates.js";
import { PreferencesFooter } from "./appearance.js";
import { useSettingsT } from "./messages.js";
import { useSettingAction, SettingsFeedbackBar } from "./feedback.js";

export function DiagnosticsSettings({ active, workspaceId }: { active: boolean; workspaceId: string | null }): ReactElement {
  const t = useSettingsT(); const prefs = useUiSettings(); const state = useRuntimeState();
  const [about, setAbout] = useFeatureState("settings:about-open", false);
  const action = useSettingAction("diagnostics"); const preferences = useSettingAction("preferences");
  return <div className="settings-section-content">
    <SettingGroup>
      <SettingRow title={t("refreshFrequency")} description={t("refreshHint")} control={<Select label={t("refreshFrequency")} labelHidden isDisabled={preferences.locked} value={String(prefs.draft.refreshIntervalMs)}
        onChange={value => { void preferences.run(() => prefs.patchDraft({ refreshIntervalMs: Number(value) as UiSettings["refreshIntervalMs"] })); }}
        options={[1000, 3000, 5000, 10000].map(value => ({ value: String(value), label: t("seconds", { count: value / 1000 }) }))} />} />
    </SettingGroup>
    <ResourceSettings active={active} />
    <SettingGroup title={t("updates")}><RendererUpdates active={active} /><RuntimeUpdates active={active} /></SettingGroup>
    <SettingGroup title={t("shortcuts")}>
      <SettingRow title={t("security")} control={<Button variant="ghost" icon="chevron-right" onPress={() => intents.openSettings("security", workspaceId)}>{t("security")}</Button>} />
      <SettingRow title={t("connectionSettings")} control={<Button variant="ghost" icon="chevron-right" onPress={() => intents.openConnection("host")}>{t("connectionSettings")}</Button>} />
    </SettingGroup>
    <div className="settings-actions">
      <Button variant="ghost" onPress={() => setAbout(true)}>{t("about")}</Button>
      <Button icon="sync" busy={action.locked} onPress={() => { void action.run(async () => {
        await Promise.all([refreshRuntimeState(),
          queryClient.refetchQueries({ queryKey: queryKeys.feature(runtimeScope(state), "settings"), type: "active" }),
          queryClient.refetchQueries({ queryKey: queryKeys.hostStartup, type: "active" })]);
      }); }}>{t("refresh")}</Button>
    </div>
    <SettingsFeedbackBar feedback={action.feedback} active={active} />
    <PreferencesFooter active={active} />
    <Dialog title={t("about")} isOpen={about && active} onOpenChange={setAbout} footer={<Button onPress={() => setAbout(false)}>{t("close")}</Button>}>
      <dl className="settings-facts">
        <div className="settings-fact"><dt>{t("version")}</dt><dd>{state?.runtimeVersion ?? t("unknown")}</dd></div>
        <div className="settings-fact"><dt>{t("tools")}</dt><dd>{state?.toolCount ?? "—"}</dd></div>
        <div className="settings-fact"><dt>{t("sessions")}</dt><dd>{state?.sessionCount ?? "—"}</dd></div>
      </dl>
    </Dialog>
  </div>;
}
