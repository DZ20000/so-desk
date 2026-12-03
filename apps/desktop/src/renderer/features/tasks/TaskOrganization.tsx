import { useMemo, useState, type ReactElement } from "react";
import type { TaskOrganizationItem } from "../../../shared.js";
import { formatDateTime } from "../../i18n/index.js";
import { notify } from "../../state/notify.js";
import { intents } from "../../state/router.js";
import { Button, InfoBar, ScrollRegion, Select, Skeleton } from "../../ui/index.js";
import { shortProjectName } from "./browser-view-model.js";
import { useTasksT } from "./messages.js";
import { useTaskOrganizationReason, useTaskOrganizationT } from "./organization-messages.js";
import { supportsTaskOrganization, useOrganizationPreview, useOrganizationWorkspace, useTaskOrganizationMutation } from "./organization-queries.js";
import { errorMessage, type TaskEntry } from "./queries.js";
import { TaskDuplicateDialog, type OrganizationSource } from "./TaskDuplicateDialog.js";
import { TaskRow } from "./TaskRow.js";
import type { ProjectRef } from "./ProjectWorkspaceDialog.js";
import "./task-organization.css";

export type TaskOrganizationView = "local" | "archive" | "history";

function ArchivePreview({ project, active, onLink }: {
  readonly project: ProjectRef; readonly active: boolean; readonly onLink: (source: OrganizationSource) => void;
}): ReactElement {
  const t = useTaskOrganizationT(); const state = useTasksT(); const reason = useTaskOrganizationReason();
  const preview = useOrganizationPreview(active ? { mode: "preview", operation: "archive", projectId: project.id } : null);
  const apply = useTaskOrganizationMutation();
  const reviewed = preview.data;
  const eligibleIds = new Set(reviewed?.eligibleTaskIds ?? []);
  const eligible = reviewed?.items.filter(item => eligibleIds.has(item.ref.taskId)) ?? [];
  const kept = reviewed?.items.filter(item => !eligibleIds.has(item.ref.taskId)) ?? [];
  const row = (item: TaskOrganizationItem) => <div role="listitem" className="tasks-organization-item"
    data-testid="task-organization-item" data-task-id={item.ref.taskId} data-eligible={eligibleIds.has(item.ref.taskId)} key={item.ref.taskId}>
    <div className="tasks-organization-summary">
      <strong>{item.title}</strong>
      <span>{state(`tasks.state.${item.status}`)} · {eligibleIds.has(item.ref.taskId) ? t("organization.archiveEligible") : item.reasons.map(reason).join(" · ")}</span>
    </div>
    <div className="tasks-organization-actions">
      <Button size="sm" variant="ghost" onPress={() => intents.openTask(item.ref.taskId)}>{t("organization.open")}</Button>
      {eligibleIds.has(item.ref.taskId) && <Button size="sm" variant="ghost" data-testid="task-organization-link"
        onPress={() => onLink({ projectId: project.id, projectName: project.name, taskId: item.ref.taskId, title: item.title, status: item.status })}>
        {t("organization.link")}
      </Button>}
    </div>
  </div>;
  const refresh = () => { apply.reset(); void preview.refetch(); };
  return <div className="tasks-organization-content" data-testid="task-archive-preview">
    <p className="tasks-organization-note">{t("organization.archiveNote")}</p>
    {preview.isPending ? <Skeleton lines={4} /> : null}
    {preview.error !== null ? <InfoBar tone="error">{t("organization.previewFailed", { error: errorMessage(preview.error) ?? "" })}</InfoBar> : null}
    {apply.error !== null ? <InfoBar tone="error">{t("organization.failed", { error: errorMessage(apply.error) ?? "" })}</InfoBar> : null}
    {reviewed !== undefined && <>
      <p className="tasks-organization-count" data-testid="task-archive-count">{t("organization.archiveCount", {
        eligible: eligible.length, kept: reviewed.examinedTaskCount - eligible.length,
      })}</p>
      <div role="list" aria-label={t("organization.archiveEligible")}>{eligible.map(row)}</div>
      {kept.length > 0 && <><h3>{t("organization.kept")}</h3><div role="list" aria-label={t("organization.kept")}>{kept.map(row)}</div></>}
    </>}
    <div className="tasks-organization-footer">
      <div className="tasks-organization-actions">
        <Button size="sm" variant="ghost" data-testid="task-archive-refresh" busy={preview.isFetching} isDisabled={apply.isPending} onPress={refresh}>{t("organization.preview")}</Button>
        <Button size="sm" variant="primary" data-testid="task-archive-apply" busy={apply.isPending}
          isDisabled={eligible.length === 0 || preview.isFetching || preview.isError || apply.isError}
          onPress={() => apply.mutate({ mode: "apply", operation: "archive", projectId: project.id, tasks: eligible.map(item => item.ref) },
            { onSuccess: result => notify({ tone: "success", message: t("organization.archived", { count: result.appliedTaskIds.length }) }) })}>
          {t("organization.archiveApply", { count: eligible.length })}
        </Button>
      </div>
      <p className="tasks-organization-note">{t("organization.previewNote")}</p>
    </div>
  </div>;
}

function ArchivedHistory({ entries, onLink }: {
  readonly entries: readonly TaskEntry[]; readonly onLink: (source: OrganizationSource) => void;
}): ReactElement {
  const t = useTaskOrganizationT(); const apply = useTaskOrganizationMutation();
  return <>
    <p className="tasks-organization-note">{t("organization.historyNote")}</p>
    {apply.error !== null && <InfoBar tone="error">{t("organization.failed", { error: errorMessage(apply.error) ?? "" })}</InfoBar>}
    <div role="list" aria-label={t("organization.history")}>
      {entries.map(entry => <div role="listitem" className="tasks-organization-item" data-testid="task-history-row" data-task-id={entry.task.id} key={entry.task.id}>
        <TaskRow entry={entry} variant="list" onOpen={item => intents.openTask(item.task.id)} />
        <p className="tasks-organization-note">{entry.task.archivedAt ? t("organization.archivedAt", { time: formatDateTime(entry.task.archivedAt) }) : null}
          {entry.task.mergedIntoTaskId ? " · " + t("organization.linked") : null}</p>
        <div className="tasks-organization-actions">
          <Button size="sm" variant="ghost" data-testid="task-history-open" onPress={() => intents.openTask(entry.task.id)}>{t("organization.open")}</Button>
          {entry.task.mergedIntoTaskId
            ? <Button size="sm" variant="ghost" data-testid="task-history-main" onPress={() => intents.openTask(entry.task.mergedIntoTaskId!)}>{t("organization.openMain")}</Button>
            : <Button size="sm" variant="ghost" data-testid="task-history-link"
              onPress={() => onLink({ projectId: entry.projectId, projectName: entry.projectName, taskId: entry.task.id, title: entry.task.title, status: entry.task.status })}>{t("organization.link")}</Button>}
          <Button size="sm" variant="ghost" data-testid="task-history-restore" busy={apply.isPending && apply.variables?.tasks[0]?.taskId === entry.task.id}
            isDisabled={apply.isPending} onPress={() => apply.mutate({ mode: "apply", operation: "restore", projectId: entry.projectId,
              tasks: [{ taskId: entry.task.id, expectedUpdatedAt: entry.task.updatedAt }] },
              { onSuccess: () => notify({ tone: "success", message: t("organization.restored") }) })}>{t("organization.restore")}</Button>
        </div>
      </div>)}
    </div>
    {entries.length === 0 ? <p className="tasks-organization-note">{t("organization.historyEmpty")}</p> : null}
  </>;
}

export function TaskOrganization({ view, active, projects, projectId, onProjectChange }: {
  readonly view: Exclude<TaskOrganizationView, "local">; readonly active: boolean;
  readonly projects: readonly ProjectRef[]; readonly projectId: string; readonly onProjectChange: (id: string) => void;
}): ReactElement {
  const t = useTaskOrganizationT();
  const history = useOrganizationWorkspace("archived", active && view === "history");
  const [source, setSource] = useState<OrganizationSource | null>(null);
  const projectOptions = useMemo(() => {
    const names = new Map(projects.map(project => [project.id, shortProjectName(project.name)]));
    for (const entry of history.entries) names.set(entry.projectId, shortProjectName(entry.projectName));
    if (projectId !== "all" && !names.has(projectId)) names.set(projectId, t("organization.project"));
    return [{ value: "all", label: t(view === "archive" ? "organization.chooseProject" : "organization.allProjects") },
      ...[...names].map(([value, label]) => ({ value, label }))];
  }, [projects, history.entries, projectId, t, view]);
  const entries = history.entries.filter(entry => projectId === "all" || entry.projectId === projectId);
  const project = projectId === "all" ? null : { id: projectId, name: projectOptions.find(option => option.value === projectId)?.label ?? t("organization.project") };
  if (!supportsTaskOrganization()) return <InfoBar tone="info">{t("organization.unsupported")}</InfoBar>;
  return <>
    <div className="tasks-organization-toolbar">
      <Select label={t("organization.project")} value={projectId} options={projectOptions} onChange={onProjectChange} testId="task-organization-project" />
      {view === "history" && <Button size="sm" variant="ghost" data-testid="task-history-refresh" busy={history.fetching} onPress={() => { void history.refresh(); }}>{t("organization.refresh")}</Button>}
    </div>
    <ScrollRegion region="task-organization" className="tasks-browser-scroll">
      {view === "archive" ? project === null ? <p className="tasks-organization-note">{t("organization.chooseProject")}</p>
        : <ArchivePreview key={project.id} project={project} active={active} onLink={setSource} />
        : <div className="tasks-organization-content" data-testid="task-archive-history">
          {history.error !== null && <InfoBar tone="error">{t("organization.historyFailed")}</InfoBar>}
          {history.loading ? <Skeleton lines={4} /> : <ArchivedHistory entries={entries} onLink={setSource} />}
          <p className="tasks-organization-note">{t("organization.loaded", { count: history.entries.length, total: history.total })}</p>
          {history.hasMore && <Button size="sm" variant="ghost" data-testid="task-history-more" busy={history.fetching}
            isDisabled={history.error !== null} onPress={() => { void history.loadMore(); }}>{t("organization.more")}</Button>}
          <p className="tasks-organization-note">{t("organization.restoreNote")}</p>
        </div>}
    </ScrollRegion>
    {source !== null && active && <TaskDuplicateDialog key={source.taskId} source={source} onClose={() => setSource(null)} />}
  </>;
}
