import { useEffect, useRef, type KeyboardEvent, type ReactElement } from "react";
import type { DesktopTaskSummary } from "../../../shared.js";
import { formatRelative, useNow } from "../../i18n/index.js";
import { useFeatureState } from "../../state/feature-state.js";
import { intents } from "../../state/router.js";
import { useRuns } from "../../state/runs.js";
import { runsInTaskScope } from "../../task-run-scope.js";
import { Button, IconButton, InfoBar, Skeleton, Tab, TabList, TabPanel, Tabs } from "../../ui/index.js";
import { useTaskBrowserT } from "./browser-messages.js";
import { useInspectorT } from "./inspector-messages.js";
import { CoordinationPanel } from "./InspectorCoordination.js";
import { DetailsPanel } from "./InspectorDetails.js";
import { progressOf } from "./model.js";
import { useConversationLayoutT } from "./conversation-layout-messages.js";
import { resolveTaskPlan } from "./resolved-plan.js";
import { TaskStepList } from "./StepPreview.js";
import { RunDetail, RunList, RunsEmpty } from "./Runs.js";
import { expandRun, setInspectorOpen, setInspectorTab, useExpandedRun, type InspectorTab } from "./ui-state.js";

export function PlanPanel({ task }: { readonly task: DesktopTaskSummary }): ReactElement {
  const t = useTaskBrowserT();
  const tl = useConversationLayoutT();
  const now = useNow(10_000);
  const plan = resolveTaskPlan(task);
  const progress = progressOf(task.progress);
  const separateReport = progress !== null && (progress.current !== plan.resolved || progress.total !== plan.total);
  const percent = plan.total === 0 ? 0 : Math.round(plan.resolved / plan.total * 100);
  return <div className="tasks-plan">
    {plan.total === 0 ? <p className="tasks-muted">{t("tasks.inspector.noSteps")}</p> : <>
      <div className="tasks-plan-progress">
        <span className="sv-tabular">{t("tasks.inspector.progress", { current: plan.resolved, total: plan.total, percent })}</span>
        <div className="tasks-progress" role="progressbar" aria-valuemin={0} aria-valuemax={plan.total}
          aria-valuenow={plan.resolved} aria-label={t("tasks.inspector.plan")}>
          <span style={{ width: `${percent}%` }} />
        </div>
      </div>
      <TaskStepList plan={plan} />
    </>}
    {separateReport ? <p className="tasks-muted" data-testid="task-reported-progress">
      {tl("tasks.plan.reportedProgress", { current: progress.current, total: progress.total })}
    </p> : null}
    <p className="tasks-muted">{t("tasks.inspector.updated", { ago: formatRelative(task.updatedAt, now) })}</p>
  </div>;
}

/** The task's runs. The selection survives tab switches; Expand shows the same run over the stream. */
function RunsPanel({ taskId, active }: { readonly taskId: string; readonly active: boolean }): ReactElement {
  const t = useTaskBrowserT();
  const ti = useInspectorT();
  const runs = useRuns({ active });
  const [selected, setSelected] = useFeatureState<string | null>(`tasks:inspector-run:${taskId}`, null);
  const expanded = useExpandedRun(taskId);
  const scoped = runsInTaskScope(runs.data ?? [], taskId);
  const expand = (runId: string) => {
    expandRun(taskId, runId);
  };
  return (
    <div className="tasks-inspector-runs">
      {runs.isPending ? <Skeleton lines={3} /> : scoped.length === 0 ? <RunsEmpty failed={runs.isError} /> : (
        <RunList runs={scoped} selectedId={selected} onOpen={setSelected} label={t("tasks.runs.label")} />
      )}
      {runs.isError && scoped.length > 0 ? <InfoBar tone="error">{t("tasks.runs.failed")}</InfoBar> : null}
      {selected === null ? null : (
        <RunDetail runId={selected} active={active && expanded !== selected} showTaskLink={false} actions={
          <IconButton icon="expand" size="sm" label={ti("tasks.runs.expand")} pressed={expanded === selected}
            data-run-expand={selected} data-testid="task-run-expand" onPress={() => expand(selected)} />
        } />
      )}
      <Button size="sm" variant="ghost" onPress={() => intents.openRuns()}>{t("tasks.browser.runs")}</Button>
    </div>
  );
}
/** The inspector is separate from messages: a sidebar or a bounded composer-adjacent panel. */
export function Inspector({ id, task, tab, active, placement, focusOnOpen }: {
  readonly id: string; readonly task: DesktopTaskSummary; readonly tab: InspectorTab;
  readonly active: boolean; readonly focusOnOpen: boolean; readonly placement: "sidebar" | "docked";
}): ReactElement {
  const t = useTaskBrowserT();
  const rootRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!focusOnOpen) return;
    const candidate = document.activeElement;
    const conversation = rootRef.current?.closest('[data-testid="task-conversation"]');
    if (candidate instanceof HTMLElement && (conversation?.contains(candidate) || candidate.dataset.taskPlanId === task.id)) {
      returnFocus.current = candidate;
      headingRef.current?.focus();
    }
  }, [focusOnOpen, task.id]);
  const close = () => {
    const conversation = rootRef.current?.closest('[data-testid="task-conversation"]');
    setInspectorOpen(task.id, false);
    if (returnFocus.current?.isConnected) returnFocus.current.focus();
    else conversation?.querySelector<HTMLElement>('[data-testid="task-plan-open"], [data-testid="task-step-preview-trigger"]')?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); close(); }
  };
  return (
    <aside id={id} ref={rootRef} className="tasks-inspector" data-testid="task-inspector" data-placement={placement} aria-labelledby={id + "-title"} onKeyDown={onKeyDown}>
      <header className="tasks-inspector-head">
        <h2 id={id + "-title"} ref={headingRef} tabIndex={-1} className="tasks-inspector-title">{t("tasks.inspector.title")}</h2>
        <IconButton icon="dismiss" size="sm" label={t("tasks.inspector.close")} data-testid="task-inspector-close" onPress={close} />
      </header>
      <Tabs selectedKey={tab} onSelectionChange={next => setInspectorTab(task.id, next)} keyboardActivation="manual">
        <TabList size="compact" aria-label={t("tasks.inspector.title")}>
          <Tab id="plan">{t("tasks.inspector.plan")}</Tab>
          <Tab id="runs">{t("tasks.inspector.runs")}</Tab>
          <Tab id="coordination" badge={task.coordinationPendingCount > 0 ? task.coordinationPendingCount : undefined}>{t("tasks.inspector.coordination")}</Tab>
          <Tab id="details">{t("tasks.inspector.details")}</Tab>
        </TabList>
        <div className="tasks-inspector-body">
          <TabPanel id="plan"><PlanPanel task={task} /></TabPanel>
          <TabPanel id="runs"><RunsPanel taskId={task.id} active={active && tab === "runs"} /></TabPanel>
          <TabPanel id="coordination"><CoordinationPanel taskId={task.id} active={active && tab === "coordination"} /></TabPanel>
          <TabPanel id="details"><DetailsPanel task={task} /></TabPanel>
        </div>
      </Tabs>
    </aside>
  );
}
