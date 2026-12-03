import { useMemo, useState, type ReactElement } from "react";
import type { DesktopTaskStatus, TaskOrganizationItem } from "../../../shared.js";
import { formatDateTime } from "../../i18n/index.js";
import { notify } from "../../state/notify.js";
import { intents } from "../../state/router.js";
import { Button, Dialog, InfoBar, SearchField, Select, Skeleton } from "../../ui/index.js";
import { shortProjectName } from "./browser-view-model.js";
import { useTasksT } from "./messages.js";
import { useTaskOrganizationReason, useTaskOrganizationT } from "./organization-messages.js";
import { useOrganizationPreview, useOrganizationWorkspace, useTaskOrganizationMutation } from "./organization-queries.js";
import { errorMessage } from "./queries.js";

export interface OrganizationSource {
  readonly taskId: string; readonly title: string; readonly status: DesktopTaskStatus;
  readonly projectId: string; readonly projectName: string;
}

export function TaskDuplicateDialog({ source, operation = "link", onClose }: {
  readonly source: OrganizationSource; readonly operation?: "link" | "merge"; readonly onClose: () => void;
}): ReactElement {
  const t = useTaskOrganizationT(); const state = useTasksT(); const reason = useTaskOrganizationReason();
  const candidates = useOrganizationWorkspace("all", true);
  const [targetId, setTargetId] = useState("");
  const [search, setSearch] = useState("");
  const preview = useOrganizationPreview(targetId === "" ? null : {
    mode: "preview", operation, projectId: source.projectId, taskIds: [source.taskId], targetTaskId: targetId,
  });
  const apply = useTaskOrganizationMutation();
  const options = useMemo(() => [
    { value: "", label: t("organization.chooseTarget") },
    ...candidates.entries.filter(entry => entry.projectId === source.projectId && entry.task.id !== source.taskId
      && entry.task.mergedIntoTaskId == null && (operation !== "merge" || entry.task.archivedAt == null) && (entry.task.id === targetId || entry.task.title.toLocaleLowerCase().includes(search.toLocaleLowerCase())))
      .map(entry => ({ value: entry.task.id, label: entry.task.title,
        description: [state(`tasks.state.${entry.task.status}`), entry.task.agent.name, formatDateTime(entry.task.updatedAt)].filter(Boolean).join(" · ") })),
  ], [candidates.entries, operation, search, source.projectId, source.taskId, state, t, targetId]);
  const sourceItem = preview.data?.items.find(item => item.ref.taskId === source.taskId);
  const targetItem = preview.data?.items.find(item => item.ref.taskId === targetId);
  const eligible = sourceItem !== undefined && targetItem !== undefined && preview.data?.eligibleTaskIds.includes(source.taskId) === true;
  const item = (entry: TaskOrganizationItem) => <div className="tasks-organization-summary">
    <strong>{entry.title}</strong><span>{state(`tasks.state.${entry.status}`)}{entry.agentName ? " · " + entry.agentName : ""}</span>
    {entry.reasons.length > 0 ? <span>{entry.reasons.map(reason).join(" · ")}</span> : null}
  </div>;
  const refresh = () => { apply.reset(); void preview.refetch(); };
  return <Dialog title={t(operation === "merge" ? "organization.merge" : "organization.link")} isOpen data-testid={operation === "merge" ? "task-merge-dialog" : "task-link-dialog"}
    onOpenChange={open => { if (!open && !apply.isPending) onClose(); }} isDismissable={!apply.isPending}
    footer={<>
      <Button variant="ghost" data-testid="task-link-cancel" isDisabled={apply.isPending} onPress={onClose}>{t("organization.cancel")}</Button>
      <Button variant="primary" data-testid="task-link-apply" busy={apply.isPending}
        isDisabled={!eligible || preview.isFetching || preview.isError || apply.isError}
        onPress={() => {
          if (sourceItem === undefined || targetItem === undefined) return;
          apply.mutate({ mode: "apply", operation, projectId: source.projectId, tasks: [sourceItem.ref], target: targetItem.ref },
            { onSuccess: () => { notify({ tone: "success", message: t(operation === "merge" ? "organization.mergeSaved" : "organization.linkSaved") }); onClose(); if (operation === "merge") intents.openTask(targetId); } });
        }}>{t(operation === "merge" ? "organization.mergeApply" : "organization.linkApply")}</Button>
    </>}>
    <div className="tasks-organization-content">
      <p className="tasks-organization-note">{shortProjectName(source.projectName)} · {t("organization.linkSource")}</p>
      {sourceItem !== undefined ? item(sourceItem) : <div className="tasks-organization-summary"><strong>{source.title}</strong><span>{state(`tasks.state.${source.status}`)}</span></div>}
      <SearchField label={t("organization.targetSearch")} value={search} maxLength={256} isDisabled={apply.isPending} onChange={setSearch} />
      <Select label={t("organization.linkTarget")} value={targetId} options={options} isDisabled={apply.isPending}
        onChange={id => { setTargetId(id); apply.reset(); }} testId="task-link-target" />
      {candidates.loading ? <Skeleton lines={2} /> : null}
      {candidates.error !== null ? <InfoBar tone="error" action={<Button size="sm" onPress={() => { void candidates.refresh(); }}>{t("organization.refresh")}</Button>}>{t("organization.historyFailed")}</InfoBar> : null}
      <p className="tasks-organization-note">{t("organization.loaded", { count: candidates.entries.length, total: candidates.total })}</p>
      {candidates.hasMore ? <Button size="sm" variant="ghost" data-testid="task-link-more" busy={candidates.fetching}
        isDisabled={apply.isPending || candidates.error !== null} onPress={() => { void candidates.loadMore(); }}>{t("organization.more")}</Button> : null}
      {targetId !== "" && preview.isPending ? <Skeleton lines={2} /> : null}
      {targetItem !== undefined ? item(targetItem) : null}
      {preview.error !== null || apply.error !== null ? <InfoBar tone="error" action={
        <Button size="sm" data-testid="task-link-preview" onPress={refresh}>{t("organization.preview")}</Button>
      }>{t("organization.failed", { error: errorMessage(apply.error ?? preview.error) ?? "" })}</InfoBar> : null}
      <p>{t(operation === "merge" ? "organization.mergeNote" : "organization.linkNote")}</p>
      <p className="tasks-organization-note">{t(operation === "merge" ? "organization.mergeRestore" : "organization.linkRestore")}</p>
    </div>
  </Dialog>;
}
