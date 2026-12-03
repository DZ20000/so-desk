import type { DesktopTaskLatestReport } from "@sovereign/control-plane-contract";

export const TASK_LATEST_REPORT_PREVIEW_LIMIT = 360;

export interface TaskLatestReportRow {
  readonly latest_report_json: string | null;
}

/** One indexed assistant row, bounded in SQLite before any content enters JavaScript. */
export function taskLatestReportProjection(taskAlias = "t"): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(taskAlias)) {
    throw new Error("Task latest report projection alias is invalid.");
  }
  return `(
    SELECT json_object(
      'messageId', m.id, 'sequence', m.sequence,
      'agentId', m.agent_id, 'agentName', m.agent_name,
      'createdAt', m.created_at,
      'contentPreview', substr(m.content, 1, ${TASK_LATEST_REPORT_PREVIEW_LIMIT + 1})
    )
    FROM task_messages m
    WHERE m.task_id = ${taskAlias}.id AND m.role = 'assistant'
    ORDER BY m.sequence DESC
    LIMIT 1
  ) AS latest_report_json`;
}

/** SQL emits these exact fields; neither presence nor current ownership changes the report. */
export function taskLatestReportFromRow(row: TaskLatestReportRow): DesktopTaskLatestReport | null {
  if (row.latest_report_json === null) return null;
  const report = JSON.parse(row.latest_report_json) as DesktopTaskLatestReport;
  let contentPreview = report.contentPreview;
  if (contentPreview.length > TASK_LATEST_REPORT_PREVIEW_LIMIT) {
    // SQLite substr counts code points; enforce the DTO's JS string bound without a lone high surrogate.
    contentPreview = contentPreview.slice(0, TASK_LATEST_REPORT_PREVIEW_LIMIT - 1).replace(/[\uD800-\uDBFF]$/u, "") + "\u2026";
  }
  return { ...report, contentPreview };
}
