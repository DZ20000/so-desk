import type { ReactElement } from "react";
import type { DesktopPermissionProfile } from "../../../shared.js";
import { desktopApi } from "../../platform/bridge.js";
import { useRuntimeState, refreshRuntimeState, useRuntimeEpoch } from "../../state/runtime-state.js";
import { useFeatureState } from "../../state/feature-state.js";
import { Button, InfoBar, LevelChip, Radio, RadioGroup, SettingGroup, SettingRow, Skeleton } from "../../ui/index.js";
import { useSettingsT } from "./messages.js";
import { applyPermission } from "./actions.js";
import { permissionScope, permissionLevel, samePermissionScope } from "./model.js";
import { SettingsFeedbackBar, useSettingAction } from "./feedback.js";
import { DirectoryChooser } from "./directory.js";
import { CapabilitySettings } from "./capabilities.js";

export function SecuritySettings({ active, workspaceId }: { active: boolean; workspaceId: string | null }): ReactElement {
  const state = useRuntimeState(); const epoch = useRuntimeEpoch(); const t = useSettingsT(); const scope = permissionScope(state, workspaceId);
  const key = "settings:permission:" + (workspaceId ?? "default") + ":" + (scope?.root ?? "inactive");
  const [draft, setDraft] = useFeatureState<DesktopPermissionProfile | null>(key, null);
  const [directoryOpen, setDirectoryOpen] = useFeatureState("settings:directory-open", false);
  const action = useSettingAction(key + ":" + epoch); const credential = useSettingAction("credential");
  const selected = draft ?? scope?.profile ?? "observe";
  const apply = async (profile: DesktopPermissionProfile) => {
    if (scope === null) return;
    const result = await applyPermission(desktopApi(), scope, profile);
    await refreshRuntimeState();
    const applied = permissionScope(result, workspaceId);
    if (samePermissionScope(applied, scope) && applied?.profile === profile) { setDraft(null); return t("permissionSaved"); }
    return t("cancelled");
  };
  return <div className="settings-section-content">
    {state === null && <Skeleton lines={2} />}
    <SettingGroup title={t("authorizedWorkspace")}>
      <SettingRow title={scope?.root ?? t(workspaceId !== null ? "inactiveScope" : "noWorkspace")}
        description={t("workspaceChangeHint")} control={<Button isDisabled={action.locked || (workspaceId !== null && scope === null)}
          onPress={() => setDirectoryOpen(true)}>{t(workspaceId === null ? "choose" : "manageDirectory")}</Button>} />
    </SettingGroup>
    <SettingGroup title={t("permissions")} meta={scope && <LevelChip level={permissionLevel(scope.profile)} />}>
      <p className="settings-secondary">{t(scope === null && workspaceId !== null ? "inactiveScope" : "permissionHint")}</p>
      <div data-testid="permission-scope" data-workspace-id={workspaceId ?? ""} aria-disabled={scope === null || action.locked}>
        <RadioGroup label={t("permissions")} labelHidden value={selected} isDisabled={scope === null || action.locked}
          onChange={value => { if (scope !== null && !action.locked) setDraft(value as DesktopPermissionProfile); }}>
          {(["observe", "workspace", "consequential", "bypass"] as const).map(profile =>
            <Radio key={profile} value={profile} title={t(profile)} description={t((profile + "Hint") as "observeHint")}
              trailing={<LevelChip level={permissionLevel(profile)} />} tone={profile === "bypass" ? "danger" : "default"} />)}
        </RadioGroup>
      </div>
      {selected === "bypass" && <InfoBar tone="warning">{t("bypassHint")}</InfoBar>}
      {scope?.profile === "bypass" && <Button variant="ghost" isDisabled={action.locked}
        onPress={() => setDraft(scope.rememberedProfile)}>{t("restoreRemembered")} · {permissionLevel(scope.rememberedProfile)}</Button>}
    </SettingGroup>
    <SettingGroup title={t("protection")}>
      {(["boundaries", "links", "fileProtection"] as const).map(item => <SettingRow key={item} title={t(item)}
        description={t((item + "Hint") as "boundariesHint")} control={<span className="settings-secondary">{t("enforced")}</span>} />)}
    </SettingGroup>
    <SettingGroup title={t("runtime")}>
      <SettingRow title={t("endpoint")} control={<code className="settings-code">{state?.endpoint ?? t("unavailable")}</code>} />
      <SettingRow title={t("restartPermission")} description={t("restoreHint")} control={scope ? <LevelChip level={permissionLevel(scope.profile)} /> : t("unavailable")} />
      <SettingRow title={t("rotateCredential")} description={t("rotateHint")} control={<Button isDisabled={state === null} busy={credential.locked}
        onPress={() => { if (state === null) return; const generation = state.credentialGeneration;
          void credential.run(async () => { const result = await desktopApi().rotateCredentials(); await refreshRuntimeState();
            return t(result.credentialGeneration > generation ? "rotated" : "cancelled"); }); }}>{t("rotateCredential")}</Button>} />
      <SettingsFeedbackBar feedback={credential.feedback} active={active} />
    </SettingGroup>
    <SettingGroup title={t("toolsCapabilities")}><CapabilitySettings active={active} /></SettingGroup>
    <footer className="settings-footer">
      <SettingsFeedbackBar feedback={action.feedback} active={active} />
      <span className="settings-secondary">{t("sharedClients")}</span>
      <Button variant="primary" busy={action.locked} isDisabled={scope === null || draft === null || draft === scope.profile}
        data-testid="permissions-apply" onPress={() => { void action.run(() => apply(selected)); }}>{t("apply")}</Button>
    </footer>
    <DirectoryChooser scope={scope} workspaceId={workspaceId} open={directoryOpen} onOpenChange={setDirectoryOpen} active={active} />
  </div>;
}
