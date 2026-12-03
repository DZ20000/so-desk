import { useEffect, useState, type ReactElement } from "react";
import type { DesktopProjectWorkspaces } from "../../../shared.js";
import { desktopApi } from "../../platform/bridge.js";
import { notify } from "../../state/notify.js";
import { refreshRuntimeState } from "../../state/runtime-state.js";
import { Button, Dialog, InfoBar, Radio, RadioGroup, Skeleton } from "../../ui/index.js";
import { useTaskBrowserT } from "./browser-messages.js";

export interface ProjectRef { readonly id: string; readonly name: string }

/**
 * Changing a project's working directory changes where new desktop operations run, so the choice
 * is a draft until the explicit Switch. Opening, reading or polling never switches anything.
 */
export function ProjectWorkspaceDialog({ project, onClose }: { readonly project: ProjectRef; readonly onClose: () => void }): ReactElement {
  const t = useTaskBrowserT();
  const [snapshot, setSnapshot] = useState<DesktopProjectWorkspaces | null>(null);
  const [draft, setDraft] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setError(null);
    desktopApi().readProjectWorkspaces(project.id)
      .then((next) => { if (current) { setSnapshot(next); setDraft(next.selectedWorkspaceId ?? ""); } })
      .catch((failure: unknown) => { if (current) setError(t("tasks.workspace.failed", { error: failure instanceof Error ? failure.message : String(failure) })); });
    return () => { current = false; };
  }, [attempt, project.id, t]);

  const change = (operation: () => Promise<DesktopProjectWorkspaces>, closeAfter: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void operation()
      .then(async (next) => {
        setSnapshot(next);
        setDraft(next.selectedWorkspaceId ?? "");
        await refreshRuntimeState();
        if (closeAfter) { notify({ tone: "success", message: t("tasks.workspace.switched") }); onClose(); }
      })
      .catch((failure: unknown) => setError(t("tasks.workspace.changeFailed", { error: failure instanceof Error ? failure.message : String(failure) })))
      .finally(() => setBusy(false));
  };

  const active = snapshot?.activeWorkspaceId ?? null;
  const canSwitch = snapshot !== null && draft !== "" && draft !== active;
  const footer = (
    <>
      <Button variant="ghost" onPress={() => change(() => desktopApi().chooseProjectWorkspace(project.id), false)} isDisabled={busy || snapshot === null}>{t("tasks.workspace.add")}</Button>
      <Button variant="ghost" onPress={onClose}>{t("tasks.workspace.cancel")}</Button>
      <Button variant="primary" busy={busy} isDisabled={!canSwitch} onPress={() => change(() => desktopApi().selectProjectWorkspace(project.id, draft), true)}>{t("tasks.workspace.switch")}</Button>
    </>
  );
  return (
    <Dialog title={t("tasks.workspace.title", { project: project.name })} isOpen onOpenChange={(open) => { if (!open) onClose(); }} isDismissable={!busy} footer={footer}>
      <p className="tasks-muted">{t("tasks.workspace.intro")}</p>
      {error === null ? null : <InfoBar tone="error" action={snapshot === null ? <Button size="sm" onPress={() => setAttempt((value) => value + 1)}>{t("tasks.workspace.retry")}</Button> : undefined}>{error}</InfoBar>}
      {snapshot === null && error === null ? <Skeleton lines={2} /> : null}
      {snapshot !== null && snapshot.workspaces.length === 0 ? <p className="tasks-muted">{t("tasks.workspace.none")}</p> : null}
      {snapshot !== null && snapshot.workspaces.length > 0 ? (
        <RadioGroup label={t("tasks.workspace.choose")} value={draft} onChange={setDraft} isDisabled={busy}>
          {snapshot.workspaces.map((workspace) => (
            <Radio key={workspace.id} value={workspace.id} title={workspace.root} className="tasks-workspace-option"
              description={workspace.id === active ? t("tasks.workspace.active") : workspace.id === snapshot.selectedWorkspaceId ? t("tasks.workspace.saved") : undefined} />
          ))}
        </RadioGroup>
      ) : null}
    </Dialog>
  );
}

/** Permission settings are scoped to the project's active working directory, never to global. */
export async function openProjectPermissions(projectId: string, onInactive: () => void, open: (workspaceId: string) => void): Promise<void> {
  try {
    const snapshot = await desktopApi().readProjectWorkspaces(projectId);
    const id = snapshot.activeWorkspaceId;
    if (id !== null && snapshot.selectedWorkspaceId === id) open(id);
    else onInactive();
  } catch {
    onInactive();
  }
}
