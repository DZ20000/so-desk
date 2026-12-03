import { taskBoardState } from "../../task-board-model.js";
import { useMemo, useState, type ReactElement } from "react";
import { intents } from "../../state/router.js";
import { Button, Dialog, InfoBar, SearchField, Select } from "../../ui/index.js";
import { useConversationLayoutT } from "./conversation-layout-messages.js";
import { useTasksT } from "./messages.js";
import { shortProjectName } from "./browser-view-model.js";
import { findTaskEntry, useCachedTaskDetail, useTaskWorkspace } from "./queries.js";
import { requestTaskComparison, startTaskComparison } from "./comparison-state.js";

/** Review two named tasks before changing the workbench layout. */
export function TaskComparisonDialog({ taskId }: { readonly taskId: string }): ReactElement {
  const t = useConversationLayoutT();
  const state = useTasksT();
  const workspace = useTaskWorkspace();
  const detail = useCachedTaskDetail(taskId);
  const source = findTaskEntry(workspace.entries, taskId);
  const [targetId, setTargetId] = useState("");
  const [search, setSearch] = useState("");
  const target = findTaskEntry(workspace.entries, targetId);
  const describe = (projectName: string, status: Parameters<typeof state>[0]) =>
    shortProjectName(projectName) + " · " + state(status);
  const options = useMemo(() => [
    { value: "", label: t("tasks.compare.choose") },
    ...workspace.entries.filter(entry => entry.task.id !== taskId && (entry.task.id === targetId
      || (entry.task.title + " " + entry.projectName).toLocaleLowerCase().includes(search.toLocaleLowerCase())))
      .map(entry => ({ value: entry.task.id, label: entry.task.title,
        description: shortProjectName(entry.projectName) + " · " + state(`tasks.state.${taskBoardState(entry.task)}`) })),
  ], [workspace.entries, taskId, targetId, search, state, t]);
  const close = () => requestTaskComparison(null);
  return <Dialog title={t("tasks.compare.title")} isOpen data-testid="task-compare-dialog"
    onOpenChange={open => { if (!open) close(); }}
    footer={<>
      <Button variant="ghost" data-testid="task-compare-cancel" onPress={close}>{t("tasks.compare.cancel")}</Button>
      <Button variant="primary" data-testid="task-compare-apply" isDisabled={target === null || target.task.id === taskId}
        onPress={() => {
          if (target === null || target.task.id === taskId) return;
          startTaskComparison(taskId, target.task.id);
          intents.openTask(taskId, { focus: "conversation" });
        }}>{t("tasks.compare.start")}</Button>
    </>}>
    <div className="tasks-comparison-choice">
      <p className="tasks-muted">{t("tasks.compare.current")}</p>
      <div className="tasks-comparison-summary" data-testid="task-compare-source">
        <strong>{detail?.task.title ?? source?.task.title ?? t("tasks.companion.loading")}</strong>
        {detail !== null ? <span>{describe(detail.task.projectName, `tasks.state.${taskBoardState(detail.task)}`)}</span>
          : source === null ? null : <span>{describe(source.projectName, `tasks.state.${taskBoardState(source.task)}`)}</span>}
      </div>
      <SearchField label={t("tasks.compare.search")} value={search} maxLength={256} onChange={setSearch} />
      <Select label={t("tasks.compare.other")} value={targetId} options={options}
        testId="task-compare-select" onChange={setTargetId} />
      {target === null ? null : <div className="tasks-comparison-summary" data-testid="task-compare-target">
        <strong>{target.task.title}</strong><span>{describe(target.projectName, `tasks.state.${taskBoardState(target.task)}`)}</span>
      </div>}
      {workspace.error === null ? null : <InfoBar tone="error" action={<Button size="sm" onPress={() => { void workspace.refresh(); }}>{t("tasks.compare.retry")}</Button>}>
        {t("tasks.compare.failed")}
      </InfoBar>}
      <p className="tasks-muted">{t("tasks.compare.description")}</p>
    </div>
  </Dialog>;
}
