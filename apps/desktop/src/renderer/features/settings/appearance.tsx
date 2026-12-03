import type { ReactElement } from "react";
import type { UiFontScale, UiScale, UiSettings } from "../../interface-preferences.js";
import { useUiSettings, setExperienceMode } from "../../state/ui-settings.js";
import { Button, Disclosure, Select, SettingGroup, SettingRow, Switch } from "../../ui/index.js";
import { useSettingsT } from "./messages.js";
import { useSettingAction, SettingsFeedbackBar } from "./feedback.js";
import { HostSettings } from "./host.js";

export function PreferencesFooter({ active }: { active: boolean }): ReactElement {
  const prefs = useUiSettings(); const t = useSettingsT(); const action = useSettingAction("preferences");
  return <footer className="settings-footer">
    <SettingsFeedbackBar active={active} feedback={action.feedback} />
    <span className="settings-secondary" data-testid="preferences-dirty" data-dirty={prefs.dirty}>{t(prefs.dirty ? "unsaved" : "noChanges")}</span>
    <div className="settings-actions">
      <Button variant="ghost" onPress={() => { void action.run(() => prefs.resetToDefaults()); }} isDisabled={action.locked}>{t("reset")}</Button>
      <Button variant="ghost" onPress={() => { void action.run(() => prefs.revert()); }} isDisabled={!prefs.dirty || action.locked}>{t("revert")}</Button>
      <Button variant="primary" data-testid="preferences-save" busy={action.locked} isDisabled={!prefs.dirty}
        onPress={() => { void action.run(async () => { await prefs.save(); return t("saved"); }); }}>{t("save")}</Button>
    </div>
  </footer>;
}
export function AppearanceSettings({ active, workspaceId }: { active: boolean; workspaceId: string | null }): ReactElement {
  const prefs = useUiSettings(); const t = useSettingsT(); const modeAction = useSettingAction("mode");
  const preview = useSettingAction("preferences");
  const patch = (value: Partial<UiSettings>) => { void preview.run(() => prefs.patchDraft(value)); };
  return <div className="settings-section-content">
    <SettingGroup>
      <SettingRow title={t("language")} description={t("languageHint")} control={<Select label={t("language")} labelHidden isDisabled={preview.locked}
        testId="locale-select" value={prefs.draft.language} onChange={value => patch({ language: value })}
        options={[{ value: "en", label: "English" }, { value: "zh-CN", label: "中文" }]} />} />
      <SettingRow title={t("theme")} control={<Select label={t("theme")} labelHidden isDisabled={preview.locked} testId="theme-select" value={prefs.draft.theme}
        onChange={value => patch({ theme: value })} options={["light", "dark", "system"].map(value => ({ value: value as "light" | "dark" | "system", label: t(value as "light" | "dark" | "system") }))} />} />
      <SettingRow title={t("mode")} description={t("modeHint")} control={<Select label={t("mode")} labelHidden value={prefs.draft.experienceMode}
        isDisabled={modeAction.locked} onChange={value => { void modeAction.run(async () => { await setExperienceMode(value); }); }}
        options={[{ value: "full", label: t("full") }, { value: "simple", label: t("simple") }]} />} />
      <SettingRow title={t("startupPage")} control={<Select label={t("startupPage")} labelHidden isDisabled={preview.locked} value={prefs.draft.startupView}
        onChange={value => patch({ startupView: value })} options={[{ value: "overview", label: t("overview") }, { value: "tasks", label: t("tasks") }, { value: "last", label: t("lastViewed") }]} />} />
    </SettingGroup>
    <SettingsFeedbackBar active={active} feedback={modeAction.feedback} />
    <Disclosure title={t("moreDisplay")} defaultExpanded={false}>
      <SettingRow title={t("scale")} description={t("scaleHint")} control={<Select label={t("scale")} labelHidden isDisabled={preview.locked} testId="ui-scale-select" value={String(prefs.draft.uiScale)}
        onChange={value => patch({ uiScale: Number(value) as UiScale })} options={[1, 1.1, 1.25, 1.5].map(value => ({ value: String(value), label: Math.round(value * 100) + "%" }))} />} />
      <SettingRow title={t("fontScale")} control={<Select label={t("fontScale")} labelHidden isDisabled={preview.locked} testId="font-scale-select" value={String(prefs.draft.fontScale)}
        onChange={value => patch({ fontScale: Number(value) as UiFontScale })} options={[1, 1.1, 1.2, 1.3].map(value => ({ value: String(value), label: Math.round(value * 100) + "%" }))} />} />
      <SettingRow title={t("reducedMotion")} control={<Switch labelHidden label={t("reducedMotion")} data-testid="reduced-motion-switch" isDisabled={preview.locked}
        isSelected={prefs.draft.reducedMotion} onChange={value => patch({ reducedMotion: value })} />} />
      <SettingRow title={t("sidebarCollapsed")} description={t("sidebarHint")} control={<Switch labelHidden label={t("sidebarCollapsed")} isDisabled={preview.locked}
        isSelected={prefs.draft.sidebarCollapsed} onChange={value => patch({ sidebarCollapsed: value })} />} />
    </Disclosure>
    <HostSettings active={active} workspaceId={workspaceId} />
    <Disclosure title={t("shortcuts")}>
      <dl className="settings-facts settings-shortcuts">
        {[["jumpTask", "Ctrl + K"], ["sendMessage", "Enter"], ["newLine", "Shift + Enter"], ["closeTop", "Esc"]].map(([label, keys]) =>
          <div className="settings-fact" key={label}><dt>{t(label as "jumpTask")}</dt><dd><kbd>{keys}</kbd></dd></div>)}
      </dl>
    </Disclosure>
    <PreferencesFooter active={active} />
  </div>;
}
