import { useEffect, useRef, type ReactElement } from "react";
import { intents, useTaskFocusRequest } from "../../state/router.js";
import { Button, Segmented, useElementWidth } from "../../ui/index.js";
import { Conversation } from "./Conversation.js";
import { TaskComparisonDialog } from "./TaskComparisonDialog.js";
import { useConversationLayoutT } from "./conversation-layout-messages.js";
import { closeTaskComparison, reconcileTaskComparison, selectComparisonTask, useComparisonRequest, useTaskComparison } from "./comparison-state.js";
import { findTaskEntry, useCachedTaskDetail, useTaskWorkspace } from "./queries.js";

/** Two keyed conversations keep their DOM, drafts and scroll when the narrow view changes tabs. */
export function TaskConversations({ taskId, lastTaskId, active, mode }: {
  readonly taskId: string | null; readonly lastTaskId: string; readonly active: boolean; readonly mode: "full" | "simple";
}): ReactElement {
  const t = useConversationLayoutT();
  const current = useTaskComparison();
  const focusRequest = useTaskFocusRequest();
  const pair = current !== null && (taskId === null || current.taskIds.includes(taskId)) ? current : null;
  const requested = useComparisonRequest();
  const { entries } = useTaskWorkspace();
  const first = useCachedTaskDetail(pair?.taskIds[0] ?? lastTaskId);
  const second = useCachedTaskDetail(pair?.taskIds[1] ?? null);
  const rootRef = useRef<HTMLDivElement>(null);
  const width = useElementWidth(rootRef);
  const narrow = mode === "simple" || width < 1040;
  const ids = pair?.taskIds ?? [lastTaskId];
  useEffect(() => { if (taskId !== null) reconcileTaskComparison(taskId); }, [taskId]);
  useEffect(() => { if (focusRequest !== null) selectComparisonTask(focusRequest.taskId); }, [focusRequest]);
  const titles = [
    first?.task.title ?? findTaskEntry(entries, ids[0])?.task.title ?? t("tasks.companion.loading"),
    second?.task.title ?? findTaskEntry(entries, ids[1])?.task.title ?? t("tasks.companion.loading"),
  ];
  const close = () => {
    if (pair === null) return;
    intents.openTask(pair.activeTaskId, { focus: "conversation" });
    closeTaskComparison();
  };
  return <div ref={rootRef} className="tasks-conversations" data-testid="task-conversations"
    data-split={pair !== null} data-narrow={narrow}>
    {pair === null ? null : <header className="tasks-comparison-bar" data-testid="task-comparison-bar">
      {narrow ? <Segmented label={t("tasks.compare.visible")} value={pair.activeTaskId}
        options={pair.taskIds.map((id, index) => ({ value: id, label: titles[index]!, testId: "task-compare-tab-" + index }))}
        onChange={selectComparisonTask} /> : <span>{t("tasks.compare.viewing")}</span>}
      <Button size="sm" variant="ghost" data-testid="task-compare-close" onPress={close}>{t("tasks.compare.close")}</Button>
    </header>}
    <div className="tasks-conversation-panes">
      {ids.map(id => {
        const visible = pair === null || !narrow || pair.activeTaskId === id;
        return <div key={id} className="tasks-conversation-pane" data-testid="task-conversation-pane" data-task-id={id}
          hidden={!visible} inert={!visible} onFocusCapture={() => selectComparisonTask(id)} onPointerDown={() => selectComparisonTask(id)}>
          <Conversation taskId={id} active={active && visible} mode={mode} paired={pair !== null} />
        </div>;
      })}
    </div>
    {active && requested !== null ? <TaskComparisonDialog key={requested} taskId={requested} /> : null}
  </div>;
}
