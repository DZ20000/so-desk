import type { ReactElement } from "react";
import { useNow } from "../../i18n/index.js";
import { intents, useCurrentConversation } from "../../state/router.js";
import { Button, InfoBar, Skeleton } from "../../ui/index.js";
import { BatchTaskSend } from "../tasks/BatchTaskSend.js";
import { TaskRow } from "../tasks/TaskRow.js";
import { taskNavigation } from "../tasks/model.js";
import { useTaskWorkspace, type TaskEntry } from "../tasks/queries.js";
import { useCollapsedTasks } from "../tasks/task-visibility.js";
import { taskIsLongInactive } from "../tasks/task-time.js";
import { setBrowserLane, setPlanSheet, showInspectorTab, startTaskOrganization } from "../tasks/ui-state.js";
import { OverviewApprovals } from "./approval-summary.js";
import { OverviewSummary } from "./Summary.js";
import { useOverviewT } from "./messages.js";
import "./overview.css";

export interface OverviewPageProps {
  readonly active: boolean;
  readonly mode?: "full" | "simple" | undefined;
}

/** Show connection setup first, followed by current work. */
export function OverviewPage({ active, mode = "full" }: OverviewPageProps): ReactElement {
  const t = useOverviewT();
  const workspace = useTaskWorkspace();
  const now = useNow(5000);
  const collapsed = useCollapsedTasks();
  const currentTaskId = useCurrentConversation();
  const { counts, eligibleGroups } = taskNavigation(workspace.entries, { currentTaskId, collapsed, now });
  const visible = (entries: readonly TaskEntry[]) => entries.filter(entry => collapsed[entry.task.id] !== true || entry.task.id === currentTaskId);
  const current = visible(eligibleGroups.current);
  const attention = visible(eligibleGroups.attention);
  const stale = eligibleGroups.unfinished.filter(entry => taskIsLongInactive(entry.task, now)).length;
  const browse = (lane: "recent" | "current" | "attention" | "collapsed") => { setBrowserLane(lane); intents.openTasksBrowser(); };
  const open = (entry: TaskEntry) => intents.openTask(entry.task.id, {
    focus: entry.task.status === "waiting-user" && entry.task.unreadUserMessageCount === 0 ? "composer" : "conversation",
  });
  const openPlan = (entry: TaskEntry) => {
    intents.openTask(entry.task.id);
    if (mode === "simple") setPlanSheet(entry.task.id, true); else showInspectorTab(entry.task.id, "plan");
  };
  return <section className="overview-page" data-testid="overview-page" data-mode={mode} aria-hidden={!active || undefined}>
    {active && <>
      <OverviewSummary active={active}/>
      <div className="overview-live">
      <header className="overview-section-header">
        <h2 className="overview-section-title" data-testid="overview-current-count" data-count={counts.current}>
          {t("overview.running", { count: counts.current })}
        </h2>
        <div className="overview-task-actions">
          <BatchTaskSend entries={eligibleGroups.current} />
          <Button size="sm" variant="ghost" onPress={() => browse("recent")} data-testid="overview-all-tasks">{t("overview.recentTasks")}</Button>
        </div>
      </header>
      {workspace.error !== null && <InfoBar tone="warning"
        action={<Button variant="ghost" isDisabled={workspace.fetching} onPress={() => { void workspace.refresh(); }}>{t("overview.retry")}</Button>}>
        {t(workspace.snapshot === null ? "overview.unavailable" : "overview.readFailed")}
      </InfoBar>}
      <section className="overview-task-group" data-testid="overview-live-tasks" aria-label={t("overview.running", { count: counts.current })}>
        {workspace.loading && workspace.snapshot === null && workspace.error === null
          ? <div className="overview-loading" aria-label={t("overview.load")}><Skeleton lines={3}/></div>
          : <div className="overview-task-rows">{current.slice(0, 5).map(entry =>
            <TaskRow key={entry.task.id} entry={entry} variant="activity" onOpen={open} onOpenPlan={openPlan}/>)}</div>}
        {current.length > 5 && <Button variant="ghost" onPress={() => browse("current")}>{t("overview.moreCurrent", { count: current.length - 5 })}</Button>}
        {current.length === 0 && counts.current > 0 && <Button variant="ghost" onPress={() => browse("collapsed")}>{t("overview.collapsedCurrent", { count: counts.current })}</Button>}
        {counts.current === 0 && workspace.snapshot !== null && workspace.error === null &&
          <p className="overview-empty">{t("overview.empty")}</p>}
      </section>
      </div>
      {counts.attention > 0 && <section className="overview-task-group" aria-label={t("overview.attention", { count: counts.attention })}>
        <header className="overview-section-header">
          <h3 className="overview-group-title" data-testid="overview-attention-count" data-count={counts.attention}>{t("overview.attention", { count: counts.attention })}</h3>
          {counts.attention > 3 && <Button size="sm" variant="ghost" onPress={() => browse("attention")}>{t("overview.viewAll")}</Button>}
        </header>
        <div className="overview-task-rows">{attention.slice(0, 3).map(entry =>
          <TaskRow key={entry.task.id} entry={entry} variant="list" onOpen={open} onOpenPlan={openPlan}/>)}</div>
        {attention.length === 0 && <Button variant="ghost" onPress={() => browse("collapsed")}>{t("overview.viewCollapsed")}</Button>}
      </section>}
      <OverviewApprovals active={active}/>
      {counts.unfinished > 0 && <section className="overview-backlog" data-testid="overview-backlog">
        <p className="overview-secondary">{stale > 0
          ? t("overview.backlogStale", { count: counts.unfinished, stale })
          : t("overview.offline", { count: counts.unfinished })}</p>
        <Button size="sm" variant="ghost" onPress={() => { startTaskOrganization(); intents.openTasksBrowser(); }}
          data-testid="overview-offline-tasks">{t("overview.organize")}</Button>
      </section>}
    </>}
  </section>;
}
