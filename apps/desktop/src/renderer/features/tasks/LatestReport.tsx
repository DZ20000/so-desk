import type { ReactElement } from "react";
import type { DesktopTaskListItem } from "../../../shared.js";
import { formatRelative, useNow } from "../../i18n/index.js";
import { useTaskActivityT } from "./activity-messages.js";
import { plainText } from "./plain-text.js";
import "./latest-report.css";

type ReportTask = Pick<DesktopTaskListItem, "latestReport" | "currentStep">;

/**
 * The Agent's latest words as plain reading text. The original author is independent of the
 * task's current owner, so the author is named whenever it differs from `ownerId`.
 */
export function LatestReport({ task, compact = false, ownerId = null, ownTime = true }: {
  readonly task: ReportTask;
  readonly compact?: boolean | undefined;
  readonly ownerId?: string | null | undefined;
  /** False when the surrounding row already shows the time: the line then appears only for another author. */
  readonly ownTime?: boolean | undefined;
}): ReactElement | null {
  const t = useTaskActivityT();
  const now = useNow(10_000);
  const report = task.latestReport;
  if (report === null || report === undefined) {
    const step = task.currentStep.trim();
    if (!step && compact) return null;
    return <span className="tasks-latest-report" data-source={step ? "reported-step" : "no-report"} data-compact={compact}>
      <span className="tasks-latest-report-content">{!step ? t("tasks.activity.noReport")
        : compact ? plainText(step) : t("tasks.activity.nowStep", { label: plainText(step) })}</span>
    </span>;
  }
  const name = report.agentName?.trim() || report.agentId?.trim() || t("tasks.activity.authorUnknown");
  const reportedAt = Date.parse(report.createdAt);
  // The shared clock may lag the newest message until its next tick.
  const ago = Number.isFinite(reportedAt)
    ? formatRelative(report.createdAt, Math.max(now, reportedAt)) : t("tasks.activity.timeUnknown");
  const showAuthor = ownerId === null || report.agentId === null || report.agentId !== ownerId;
  const text = report.contentPreview ? plainText(report.contentPreview) : "";
  return <span className="tasks-latest-report" data-source="report" data-compact={compact} data-message-id={report.messageId}>
    <span className="tasks-latest-report-content" data-empty={text === "" || undefined}>{text || t("tasks.activity.emptyReport")}</span>
    {compact || (!showAuthor && !ownTime) ? null : <span className="tasks-latest-report-attribution">
      {showAuthor ? t("tasks.activity.reportBy", { name, ago }) : ago}
    </span>}
  </span>;
}
