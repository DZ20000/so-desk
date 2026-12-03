import type { DesktopTaskArchiveFilter } from "@sovereign/control-plane-contract";
import { taskExecutionRunningSql } from "./task-executions.js";

/** Shared desktop/MCP activity order. A persisted task status alone is not a live execution. */
export function taskActivityOrderSql(archiveFilter: DesktopTaskArchiveFilter, nowExpression = "?"): string {
  return archiveFilter === "archived" ? "t.archived_at DESC, t.rowid ASC"
    : `p.updated_at DESC, p.rowid ASC,
      CASE WHEN ${taskExecutionRunningSql(nowExpression)} THEN 0
        WHEN t.status IN ('waiting-user','blocked') THEN 1 ELSE 2 END,
      t.updated_at DESC, t.rowid ASC`;
}
