import { taskQueryRequest, taskQueryTraversal, taskQueryBoundary, nextTaskQueryCursor, normalizedTaskArchiveFilter } from "./task-query-request.js";
import type { SQLInputValue } from "node:sqlite";
import { taskActivityOrderSql } from "./task-query-order.js";
import { taskSearchEvidence, taskSearchPlan, taskSearchWhere } from "./task-search-plan.js";
import { taskExecutionProjection, taskExecutionRunningSql } from "./task-executions.js";
import type { DesktopTaskArchiveFilter, DesktopTaskProjectSummary, DesktopTaskWorkspaceSnapshot, DesktopTaskWorkspaceSearch } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";
import { TASK_SESSION_ONLINE_AFTER_MS, taskSessionLeaseProjection } from "./task-session-leases.js";
import { taskRegistryProjection } from "./task-registry-projection.js";
import { MAX_PROJECTS, MAX_TASK_SNAPSHOT_BYTES, TASK_SCHEMA_VERSION, boundedText, compactPreview, isoNow,
  normalizedSnapshotLimit, normalizedSnapshotOffset, taskFromRow, taskListItem, type ProjectRow, type TaskRow } from "./task-registry-model.js";
import type { TaskStatementCache } from "./task-statement-cache.js";

interface Scope {
  readonly projectMatches?: (project: ProjectRow) => boolean;
  readonly principalId?: string;
  readonly cursorScope?: string;
}
interface ProjectCounts {
  readonly project_id: string;
  readonly task_count: number;
  readonly active_count: number;
  readonly attention_count: number;
  readonly online_count: number;
  readonly non_terminal_count: number;
  readonly updated_at: string;
}

/** SQL counts and bounded rows keep archived history reachable without loading it all. */
export function taskWorkspacePage(
  statements: TaskStatementCache, revision: number, scope: Scope,
  offsetValue?: number, limitValue?: number, archiveFilterValue?: DesktopTaskArchiveFilter, searchValue?: DesktopTaskWorkspaceSearch,
): DesktopTaskWorkspaceSnapshot {
  const requestedOffset = normalizedSnapshotOffset(offsetValue), requestedLimit = normalizedSnapshotLimit(limitValue);
  if (searchValue !== undefined && (searchValue === null || typeof searchValue !== "object" || typeof searchValue.query !== "string")) {
    throw new RuntimeError("INVALID_INPUT", "Task search must include a query string.", 400);
  }
  const text = boundedText(searchValue?.query, "Task search", 256);
  const plan = taskSearchPlan(text, searchValue?.searchMode);
  const search = text ? { query: text, searchMode: plan.mode } : undefined;
  const archiveFilter = normalizedTaskArchiveFilter(archiveFilterValue), observedAt = isoNow(), now = Date.parse(observedAt);
  const cursorScope = "native-task-workspace:" + JSON.stringify([scope.principalId ?? null, scope.cursorScope ?? "all"]);
  const request = search ? taskQueryRequest({ query: text, searchMode: plan.mode, archiveFilter, detail: "full",
    cursor: searchValue?.cursor ?? "start", offset: requestedOffset, limit: requestedLimit }, cursorScope) : null;
  const offset = request?.offset ?? requestedOffset;
  const projects = (statements.prepare(
    "SELECT id, root, normalized_root, name, created_at, updated_at FROM task_projects ORDER BY updated_at DESC, rowid ASC LIMIT ?",
  ).all(MAX_PROJECTS) as unknown as ProjectRow[]).filter(project => scope.projectMatches?.(project) ?? true);
  const empty: DesktopTaskWorkspaceSnapshot = {
    schemaVersion: TASK_SCHEMA_VERSION, generatedAt: observedAt, revision, offset, limit: 0,
    totalTaskCount: 0, totalProjectCount: 0, nextOffset: null, projects: [], ...(search ? { search, order: "created-desc" as const, nextCursor: null } : {}),
  };
  if (projects.length === 0) return empty;
  const parameters: SQLInputValue[] = projects.map(project => project.id);
  const filters = [`t.project_id IN (${projects.map(() => "?").join(",")})`];
  if (scope.principalId !== undefined) { filters.push("t.principal_id = ?"); parameters.push(scope.principalId); }
  const maximumRowid = request?.cursor === "start" ? Number((statements.prepare(
    "SELECT COALESCE(MAX(t.rowid), 0) AS value FROM tasks t WHERE " + filters.join(" AND "),
  ).get(...parameters) as { value: number }).value) : 0;
  const cursor = request === null ? null : taskQueryTraversal(request, cursorScope, maximumRowid);
  if (cursor) { filters.push("t.rowid <= ?"); parameters.push(cursor.upperRowid); }
  if (archiveFilter !== "all") filters.push(`t.archived_at IS ${archiveFilter === "archived" ? "NOT " : ""}NULL`);
  if (search) { const predicate = taskSearchWhere(plan); filters.push(predicate.sql); parameters.push(...predicate.values); }
  const where = filters.join(" AND ");
  const counts = statements.prepare(`
    SELECT project_id, COUNT(*) AS task_count,
      SUM(CASE WHEN ${taskExecutionRunningSql("?")} THEN 1 ELSE 0 END) AS active_count,
      SUM(status IN ('waiting-user','blocked','failed')) AS attention_count,
      COUNT(DISTINCT CASE WHEN agent_id IS NOT NULL AND session_closed_at_unix_ms IS NULL
        AND session_expires_at_unix_ms > ? AND ? - session_last_seen_at_unix_ms <= ${TASK_SESSION_ONLINE_AFTER_MS}
        THEN agent_id END) AS online_count,
      SUM(status NOT IN ('succeeded','failed','cancelled')) AS non_terminal_count, MAX(updated_at) AS updated_at
    FROM (SELECT t.project_id, t.status, t.agent_id, t.updated_at, ${taskSessionLeaseProjection("t")}, ${taskExecutionProjection("t")}
      FROM tasks t WHERE ${where})
    GROUP BY project_id
  `).all(observedAt, now, now, ...parameters) as unknown as ProjectCounts[];
  const totalTaskCount = counts.reduce((sum, project) => sum + project.task_count, 0);
  const pageSize = cursor ? requestedLimit : Math.min(requestedLimit, Math.max(0, totalTaskCount - offset));
  const boundary = taskQueryBoundary(cursor);
  const rows = pageSize === 0 ? [] : statements.prepare(`
    SELECT t.id, t.project_id, p.name AS project_name, p.root AS project_root,
      t.title, t.category, t.status, t.source, t.archived_at, t.merged_into_task_id,
      ${search ? 't.summary' : 'substr(t.summary, 1, 241)'} AS summary, substr(t.current_step, 1, 241) AS current_step,
      t.progress_current, t.progress_total,
      CASE WHEN t.progress_label IS NULL THEN NULL ELSE substr(t.progress_label, 1, 121) END AS progress_label,
      '[]' AS steps_json, t.agent_id,
      CASE WHEN t.agent_name IS NULL THEN NULL ELSE substr(t.agent_name, 1, 121) END AS agent_name,
      t.principal_id, t.last_heartbeat_at,
      CASE WHEN t.last_activity_label IS NULL THEN NULL ELSE substr(t.last_activity_label, 1, 161) END AS last_activity_label,
      t.last_activity_at, t.agent_ack_sequence, t.next_message_sequence,
      t.created_at, t.updated_at, t.completed_at, ${taskRegistryProjection("t")}
    FROM tasks t JOIN task_projects p ON p.id = t.project_id WHERE ${where}${boundary.sql}
    ORDER BY ${cursor ? "t.created_at DESC, t.id DESC" : taskActivityOrderSql(archiveFilter)}
    LIMIT ? OFFSET ?
  `).all(observedAt, ...parameters, ...boundary.values, ...(cursor || archiveFilter === "archived" ? [] : [observedAt]), pageSize + (cursor ? 1 : 0), cursor ? 0 : offset) as unknown as TaskRow[];
  const items = rows.slice(0, pageSize).map(row => ({ projectId: row.project_id, task: { ...taskListItem(taskFromRow(row)),
    ...(search ? taskSearchEvidence(statements, { id: row.id, title: row.title, summary: row.summary }, plan) : {}) } }));
  const byProject = new Map(projects.map(project => [project.id, project]));
  const totals = new Map(counts.map(project => [project.project_id, project]));
  const buildPage = (size: number): DesktopTaskWorkspaceSnapshot => {
    const selected = new Map<string, typeof items>();
    for (const item of items.slice(0, size)) {
      const group = selected.get(item.projectId) ?? []; group.push(item); selected.set(item.projectId, group);
    }
    const result: DesktopTaskProjectSummary[] = [...selected].map(([projectId, group]) => {
      const project = byProject.get(projectId)!, count = totals.get(projectId)!;
      return {
        id: project.id, name: compactPreview(project.name, 160), root: project.root,
        status: count.attention_count > 0 ? "attention" : count.active_count > 0 ? "active"
          : count.non_terminal_count === 0 ? "completed" : "idle",
        taskCount: count.task_count, activeTaskCount: count.active_count,
        attentionTaskCount: count.attention_count, onlineAgentCount: count.online_count,
        updatedAt: count.updated_at, tasks: group.map(item => item.task),
      };
    });
    const more = cursor ? size < rows.length : offset + size < totalTaskCount;
    return { ...empty, limit: size, totalTaskCount, totalProjectCount: counts.length,
      nextOffset: more ? offset + size : null, ...(cursor ? { nextCursor: more ? nextTaskQueryCursor(cursor, rows[size - 1], size) : null } : {}), projects: result };
  };
  let size = items.length, snapshot = buildPage(size);
  while (size > 1 && Buffer.byteLength(JSON.stringify(snapshot, null, 2), "utf8") > MAX_TASK_SNAPSHOT_BYTES) {
    size = Math.max(1, Math.floor(size / 2)); snapshot = buildPage(size);
  }
  if (Buffer.byteLength(JSON.stringify(snapshot, null, 2), "utf8") > MAX_TASK_SNAPSHOT_BYTES) {
    throw new RuntimeError("POLICY_DENIED", "One task snapshot item exceeds the bounded control-plane response size.", 409);
  }
  return snapshot;
}
