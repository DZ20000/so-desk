import { TaskExecutionClock } from "./TaskExecutionClock.js";
import type { ReactElement } from "react";
import { formatDateTime, formatRelative, useLocale, useNow, type Locale } from "../../i18n/index.js";
import { cx } from "../../ui/index.js";
import { taskActivityKind, taskBoardState, taskBusinessUpdatedAt } from "./model.js";
import { useTasksT } from "./messages.js";
import { useTaskActivityT } from "./activity-messages.js";
import { LatestReport } from "./LatestReport.js";
import { StepPreview } from "./StepPreview.js";
import { taskIsLongInactive } from "./task-time.js";
import type { TaskEntry } from "./queries.js";
import { useTaskUnread } from "./unread.js";
import "./rows.css";

/** “12s”, “2m”, “3h” — the compact age used in the sidebar. */
export function compactAge(value: string, now: number, locale: Locale): string {
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return "";
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  const units = locale === "zh-CN" ? ["秒", "分", "小时", "天"] : ["s", "m", "h", "d"];
  if (seconds < 60) return `${seconds}${units[0]}`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}${units[1]}`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}${units[2]}`;
  if (seconds < 86_400 * 30) return `${Math.floor(seconds / 86_400)}${units[3]}`;
  return formatDateTime(value, "date");
}

export interface TaskRowProps {
  readonly entry: TaskEntry;
  readonly variant?: "activity" | "list" | "sidebar" | "overview" | "browser" | "simple" | undefined;
  readonly selected?: boolean | undefined;
  readonly anchored?: boolean | undefined;
  readonly showProject?: boolean | undefined;
  readonly onOpen: (entry: TaskEntry) => void;
  readonly onOpenPlan?: ((entry: TaskEntry) => void) | undefined;
}

/**
 * A flat row: title and one short state, the Agent's latest words as plain text, then context.
 * The row opener and the step trigger are siblings, so each has one keyboard action.
 */
export function TaskRow({ entry, variant = "list", selected = false, anchored = false, showProject = true, onOpen, onOpenPlan }: TaskRowProps): ReactElement {
  const t = useTasksT();
  const ta = useTaskActivityT();
  const locale = useLocale();
  const now = useNow(10_000);
  const unread = useTaskUnread(entry.task);
  const { task } = entry;
  const namePath = entry.projectName.replaceAll("\\", "/");
  const pathName = namePath.startsWith("/") || (namePath[1] === ":" && namePath[2] === "/");
  const projectName = pathName ? namePath.split("/").filter(Boolean).at(-1) ?? entry.projectName : entry.projectName;
  const state = taskBoardState(task, now);
  const kind = taskActivityKind(task, now);
  const recordedLabel = t(`tasks.state.${task.status}`);
  const executionLabel = t(`tasks.state.${state}`);
  const waiting = task.unreadUserMessageCount;
  const pendingLabel = waiting > 0 ? t("tasks.row.waitingAck", { count: waiting }) : null;
  const stateLabel = task.status === "waiting-user" && pendingLabel !== null ? pendingLabel : executionLabel;
  const owner = task.agent.name?.trim() || task.agent.id?.trim() || ta("tasks.activity.unassigned");
  const updatedAt = taskBusinessUpdatedAt(task);
  const timeLabel = updatedAt === null ? null : formatRelative(updatedAt, Math.max(now, Date.parse(updatedAt)));
  const inactive = taskIsLongInactive(task, now);
  const report = task.latestReport;
  const differentAuthor = report?.agentId !== null && report?.agentId !== undefined && task.agent.id !== null && report.agentId !== task.agent.id;
  const label = [task.title, stateLabel, unread ? t("tasks.row.unread") : null].filter(Boolean).join(", ");
  const common = {
    type: "button" as const,
    "data-testid": "task-entry", "data-task-id": task.id, "data-state": state,
    "data-recorded-status": task.status, "data-anchored": anchored || undefined, "data-roving-item": "",
    "aria-current": selected ? ("page" as const) : undefined,
    "aria-label": label, onClick: () => onOpen(entry),
  };
  if (variant === "sidebar") {
    const age = updatedAt === null ? null : compactAge(updatedAt, Math.max(now, Date.parse(updatedAt)), locale);
    return <button {...common} className="sv-row tasks-row" data-variant="sidebar" title={task.title + " · " + stateLabel}>
      <span className="tasks-row-sidebar-text">
        <span className="tasks-row-title sv-truncate">{task.title}</span>
        <span className="tasks-row-sidebar-line">
          <span className="tasks-row-sidebar-detail sv-truncate">{owner} · {stateLabel}</span>
          {task.execution ? <TaskExecutionClock execution={task.execution} compact />
            : age === null || age === "" ? null : <time className="tasks-row-age" dateTime={updatedAt ?? undefined} title={timeLabel ?? undefined}>{age}</time>}
        </span>
      </span>
      {unread ? <span className="tasks-unread-dot" aria-hidden="true" /> : null}
    </button>;
  }
  const activity = variant === "activity" || variant === "overview" || (variant === "simple" && kind === "current");
  const terminal = task.status === "succeeded" || task.status === "cancelled";
  const visibleState = !terminal && inactive && kind !== "attention" ? ta("tasks.activity.longInactive") : stateLabel;
  const activityContext = pendingLabel ?? (differentAuthor ? ta("tasks.activity.ownerReportPending")
    : visibleState);
  const time = updatedAt === null ? null
    : <time className="tasks-row-time" dateTime={updatedAt} data-time-kind="updated" title={timeLabel ?? undefined} aria-label={timeLabel ?? undefined}>{timeLabel}</time>;
  return <div className={cx("tasks-row-card", activity ? "tasks-activity-card" : "tasks-recent-row")}
    data-variant={activity ? "activity" : "list"} data-selected={selected || undefined} data-anchored={anchored || undefined}>
    <button {...common} className="tasks-row-open" data-variant={activity ? "activity" : "list"} title={task.title}>
      <span className="tasks-row-heading">
        <span className="tasks-row-title">{task.title}</span>
        {unread ? <span className="tasks-unread-dot" aria-hidden="true" /> : null}
        {activity ? null : <span className="tasks-row-caption" title={recordedLabel}>{visibleState}</span>}
      </span>
      {/* The footer carries the time; the report line is kept only to name a different author. */}
      <LatestReport task={task} compact={!activity} ownerId={task.agent.id} ownTime={!activity} />
    </button>
    <span className="tasks-row-footer">
      {activity ? <>
        <span className="tasks-row-context" title={owner + " · " + activityContext}><span className="tasks-row-owner">{owner}</span>{" · "}<span>{activityContext}</span></span>
        {time}
        <StepPreview task={task} onOpenPlan={() => (onOpenPlan ?? onOpen)(entry)} />
      </> : <>
        <span className="tasks-row-context">
          {showProject ? projectName : owner}
          {pendingLabel !== null && task.status !== "waiting-user" ? <span className="tasks-row-receipt"> · {pendingLabel}</span> : null}
        </span>
        {time}
      </>}
    </span>
  </div>;
}
