import type { TaskListPage, TaskListQuery, TaskQueryItem, TaskQueryProject } from "@sovereign/control-plane-contract";
import { fitResponsePage, RESPONSE_TOKEN_ESTIMATE } from "@sovereign/runtime-core";
import type { SQLInputValue } from "node:sqlite";
import { isoNow, requiredText, taskFromRow, taskListItem, type TaskRow } from "./task-registry-model.js";
import { taskRegistryProjection } from "./task-registry-projection.js";
import { nextTaskQueryCursor, taskQueryBoundary, taskQueryTraversal, taskQueryRequest, type TaskQueryFilter } from "./task-query-request.js";
import type { TaskStatementCache } from "./task-statement-cache.js";
import { taskSearchEvidence, taskSearchPlan, taskSearchWhere } from "./task-search-plan.js";
import { taskActivityOrderSql } from "./task-query-order.js";
import { taskExecutionProjection } from "./task-executions.js";

interface QueryRow {
  readonly id: string; readonly title: string; readonly status: TaskQueryItem["status"];
  readonly created_at: string; readonly updated_at: string; readonly project_id: string;
  readonly project_name: string; readonly project_root: string;
  readonly summary: string; readonly current_step: string;
}
interface Counts { readonly task_count: number; readonly project_count: number; }

function queryWhere(principalId: string, filter: TaskQueryFilter, upperRowid: number | null): { where: string; values: SQLInputValue[] } {
  // Identical owner fence to snapshotForPrincipal/taskForPrincipal, including all counts and message EXISTS.
  const clauses = ["t.principal_id = ?"], values: SQLInputValue[] = [principalId];
  if (upperRowid !== null) { clauses.push("t.rowid <= ?"); values.push(upperRowid); }
  if (filter.archiveFilter !== "all") clauses.push("t.archived_at IS " + (filter.archiveFilter === "archived" ? "NOT " : "") + "NULL");
  for (const [value, column, operator] of [
    [filter.projectId, "t.project_id", "="], [filter.status, "t.status", "="],
    [filter.updatedAfter, "t.updated_at", ">="], [filter.updatedBefore, "t.updated_at", "<="],
  ] as const) if (value !== undefined) { clauses.push(column + " " + operator + " ?"); values.push(value); }
  const search = taskSearchWhere(taskSearchPlan(filter.query, filter.searchMode));
  clauses.push(search.sql); values.push(...search.values);
  return { where: clauses.join(" AND "), values };
}

function projectItem(statements: TaskStatementCache, row: QueryRow, filter: TaskQueryFilter): TaskQueryItem {
  const base = { id: row.id, title: row.title, status: row.status, updatedAt: row.updated_at };
  const content = filter.detail === "full"
    ? { ...taskListItem(taskFromRow(row as TaskRow)), ...base, summary: row.summary, currentStep: row.current_step }
    : filter.detail === "summary" ? { ...base, summary: row.summary, currentStep: row.current_step } : base;
  return { ...content, ...(filter.query === "" ? {} : taskSearchEvidence(statements, row, taskSearchPlan(filter.query, filter.searchMode))) };
}

/** MCP-only projection; desktop snapshots deliberately continue through taskWorkspacePage. */
export function taskMcpQuery(
  statements: TaskStatementCache, revision: number, principalValue: string, input: TaskListQuery,
): TaskListPage {
  const principalId = requiredText(principalValue, "Principal id", 160);
  const request = taskQueryRequest(input, principalId), { filter, offset, limit, limits } = request;
  const observedAt = isoNow();
  const maximumRowid = request.cursor === "start" ? Number((statements.prepare("SELECT COALESCE(MAX(rowid), 0) AS value FROM tasks WHERE principal_id = ?").get(principalId) as { value: number }).value) : 0;
  const cursor = taskQueryTraversal(request, principalId, maximumRowid);
  const base = queryWhere(principalId, filter, cursor?.upperRowid ?? null);
  const counts = statements.prepare(
    "SELECT COUNT(*) AS task_count, COUNT(DISTINCT t.project_id) AS project_count FROM tasks t WHERE " + base.where,
  ).get(...base.values) as unknown as Counts;
  const boundary = taskQueryBoundary(cursor), whereValues = [...base.values, ...boundary.values];
  const projection = filter.detail === "full"
    ? "t.*, p.name AS project_name, p.root AS project_root, " + taskRegistryProjection("t")
    : "t.id, t.title, t.status, t.created_at, t.updated_at, t.project_id, p.name AS project_name, " +
      "'' AS project_root, " + (filter.detail !== "minimal" || filter.query !== "" ? "t.summary" : "''") + " AS summary, " +
      (filter.detail !== "minimal" ? "t.current_step" : "''") + " AS current_step, " + taskExecutionProjection("t");
  const order = cursor !== null ? "t.created_at DESC, t.id DESC" : taskActivityOrderSql(filter.archiveFilter);
  const rows = statements.prepare("SELECT " + projection + " FROM tasks t JOIN task_projects p ON p.id = t.project_id WHERE " +
    base.where + boundary.sql + " ORDER BY " + order + " LIMIT ? OFFSET ?").all(
      ...(filter.detail === "full" ? [observedAt] : []), ...whereValues, ...(cursor === null && filter.archiveFilter !== "archived" ? [observedAt] : []),
      limit + 1, cursor === null ? offset : 0,
    ) as unknown as QueryRow[];
  const items = rows.slice(0, limit).map(row => ({ row, item: projectItem(statements, row, filter) }));
  return fitResponsePage({
    items, limits: { maxBytes: Math.floor(limits.maxBytes / 2), maxEstimatedTokens: Math.floor(limits.maxEstimatedTokens / 2) },
    buildPage(selected): TaskListPage {
      const projects = new Map<string, { id: string; name: string; root?: string; tasks: TaskQueryItem[] }>();
      for (const { row, item } of selected) {
        let project = projects.get(row.project_id);
        if (project === undefined) {
          project = { id: row.project_id, name: row.project_name, ...(filter.detail === "full" ? { root: row.project_root } : {}), tasks: [] };
          projects.set(row.project_id, project);
        }
        project.tasks.push(item);
      }
      const more = selected.length < rows.length, nextOffset = more ? offset + selected.length : null;
      const last = selected.at(-1)?.row;
      return {
        schemaVersion: "scr.task-workspace/v1", generatedAt: observedAt, revision, offset, limit: selected.length,
        totalTaskCount: counts.task_count, totalProjectCount: counts.project_count, nextOffset,
        nextCursor: more ? nextTaskQueryCursor(cursor, last, selected.length) : null,
        order: cursor === null ? "activity" : "created-desc", detail: filter.detail,
        projects: [...projects.values()] satisfies readonly TaskQueryProject[],
        responseBudget: { scope: "call-tool-result", ...limits, tokenEstimate: RESPONSE_TOKEN_ESTIMATE },
      };
    },
  });
}
