import type { ReactElement } from "react";
import { useTaskComparison } from "./comparison-state.js";
import { IconButton } from "../../ui/index.js";
import { useTaskBrowserT } from "./browser-messages.js";
import { findTaskEntry, useCachedTaskDetail, useTaskWorkspace } from "./queries.js";
import { setInspectorOpen, showInspectorTab, useInspector } from "./ui-state.js";

/** The open conversation stays beside the task picker in the workbench. */
export function TaskBandContext({ taskId, mode }: { readonly taskId: string; readonly mode: "full" | "simple" }): ReactElement {
  const t = useTaskBrowserT();
  const comparison = useTaskComparison();
  const selectedId = comparison !== null && comparison.taskIds.includes(taskId) ? comparison.activeTaskId : taskId;
  const detail = useCachedTaskDetail(selectedId);
  const { entries } = useTaskWorkspace();
  const entry = findTaskEntry(entries, selectedId);
  const inspector = useInspector(selectedId);
  const project = detail?.task.projectName ?? entry?.projectName ?? null;
  const title = detail?.task.title ?? entry?.task.title ?? selectedId;
  return (
    <>
      <h1 className="shell-band-title tasks-crumb" title={project === null ? title : `${project} › ${title}`}>
        {project === null ? null : <span className="tasks-crumb-project">{project} › </span>}
        <span>{title}</span>
      </h1>
      {mode === "full" ? (
        <IconButton
          icon="panel-right"
          size="sm"
          className="tasks-inspector-toggle"
          label={inspector.open ? t("tasks.inspector.hide") : t("tasks.inspector.open")}
          pressed={inspector.open}
          data-testid="task-plan-open"
          data-task-plan-id={selectedId}
          onPress={() => (inspector.open ? setInspectorOpen(selectedId, false) : showInspectorTab(selectedId, "plan"))}
        />
      ) : null}
    </>
  );
}

/** A detached window never loads the workspace-wide Task index to obtain its title. */
export function TaskWindowBandContext({ taskId }: { readonly taskId: string }): ReactElement {
  const detail = useCachedTaskDetail(taskId);
  const project = detail?.task.projectName ?? null;
  const title = detail?.task.title ?? taskId;
  return <h1 className="shell-band-title tasks-crumb" data-testid="task-window-title" title={project === null ? title : project + " › " + title}>
    {project === null ? null : <span className="tasks-crumb-project">{project} › </span>}<span>{title}</span>
  </h1>;
}
