import type { ReactElement } from "react";
import { useQuery } from "@tanstack/react-query";
import { desktopApi } from "../../platform/bridge.js";
import { refreshRuntimeState, useRuntimeEpoch } from "../../state/runtime-state.js";
import { useFeatureState } from "../../state/feature-state.js";
import { queryKeys } from "../../state/query.js";
import { intents } from "../../state/router.js";
import { Button, Dialog, InfoBar, Select, Skeleton } from "../../ui/index.js";
import { InactiveWorkspaceError, requirePermissionScope } from "./actions.js";
import type { PermissionScope } from "./model.js";
import { SettingsFeedbackBar, useSettingAction } from "./feedback.js";
import { useSettingsT } from "./messages.js";

export function DirectoryChooser({ scope, workspaceId, open, onOpenChange, active }: {
  scope: PermissionScope | null; workspaceId: string | null; open: boolean; onOpenChange(value: boolean): void; active: boolean;
}): ReactElement {
  const t = useSettingsT(); const project = scope?.projectId ?? null; const epoch = useRuntimeEpoch();
  const [selected, setSelected] = useFeatureState<string | null>("settings:directory:" + (project ?? "default"), null);
  const action = useSettingAction("directory");
  const folders = useQuery({ queryKey: queryKeys.feature("settings", "directories", project ?? "default", epoch),
    queryFn: () => desktopApi().readProjectWorkspaces(project!), enabled: open && active && project !== null });
  const value = selected ?? folders.data?.selectedWorkspaceId ?? "";
  const select = async () => {
    if (scope === null || project === null || !folders.data?.workspaces.some(folder => folder.id === value)) return;
    await requirePermissionScope(desktopApi(), scope);
    const result = await desktopApi().selectProjectWorkspace(project, value);
    await refreshRuntimeState(); await folders.refetch();
    if (result.activeWorkspaceId === value) { intents.openSettings("security", value); onOpenChange(false); return t("updated"); }
    return t("cancelled");
  };
  const choose = async () => {
    if (workspaceId !== null && scope === null) throw new InactiveWorkspaceError();
    if (scope?.projectId) {
      await requirePermissionScope(desktopApi(), scope);
      const result = await desktopApi().chooseProjectWorkspace(scope.projectId);
      await refreshRuntimeState(); await folders.refetch();
      if (result.activeWorkspaceId !== null) intents.openSettings("security", result.activeWorkspaceId);
    } else {
      await desktopApi().chooseWorkspace();
      await refreshRuntimeState();
    }
    onOpenChange(false);
  };
  return <Dialog title={t("directory")} isOpen={open && active} isDismissable={!action.locked} onOpenChange={value => { if (!action.locked) onOpenChange(value); }}
    footer={<><Button variant="ghost" isDisabled={action.locked} onPress={() => onOpenChange(false)}>{t("cancel")}</Button>
      <Button isDisabled={action.locked || (workspaceId !== null && scope === null)} onPress={() => { void action.run(choose); }}>{t("choose")}</Button>
      {project !== null && <Button variant="primary" busy={action.locked} isDisabled={scope === null || folders.isError || !folders.data?.workspaces.some(folder => folder.id === value) || folders.data.activeWorkspaceId === value}
        onPress={() => { void action.run(select); }}>{t("switchDirectory")}</Button>}</>}>
    <InfoBar tone="warning">{t("workspaceChangeHint")}</InfoBar>
    {project !== null && <><p className="settings-secondary">{t("directoryHint")}</p>
      {folders.isPending ? <Skeleton lines={2} /> : folders.isError ? <InfoBar tone="error">{t("readFailed")}</InfoBar> :
        <Select label={t("directory")} value={value} onChange={setSelected} isDisabled={action.locked}
          options={(folders.data?.workspaces ?? []).map(folder => ({ value: folder.id, label: folder.root }))} />}</>}
    <SettingsFeedbackBar feedback={action.feedback} active={active && open} />
  </Dialog>;
}
