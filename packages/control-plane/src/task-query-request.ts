import type { SQLInputValue } from "node:sqlite";
import { createHash } from "node:crypto";
import type { TaskListDetail, TaskListQuery, TaskSearchMode, DesktopTaskArchiveFilter, DesktopTaskStatus } from "@sovereign/control-plane-contract";
import { DEFAULT_RESPONSE_BUDGET, MIN_RESPONSE_BUDGET, MAX_RESPONSE_BUDGET, RuntimeError, type ResponseBudgetLimits } from "@sovereign/runtime-core";
import { boundedText, normalizedSnapshotLimit, normalizedSnapshotOffset, requiredText, validStatus } from "./task-registry-model.js";
import { taskSearchPlan } from "./task-search-plan.js";

export interface TaskQueryFilter {
  readonly archiveFilter: DesktopTaskArchiveFilter;
  readonly query: string;
  readonly searchMode?: TaskSearchMode;
  readonly projectId?: string;
  readonly status?: DesktopTaskStatus;
  readonly updatedAfter?: string;
  readonly updatedBefore?: string;
  readonly detail: TaskListDetail;
}
export interface TaskQueryCursor {
  readonly version: 1;
  readonly principal: string;
  readonly filter: TaskQueryFilter;
  readonly upperRowid: number;
  readonly after: { readonly createdAt: string; readonly id: string } | null;
  readonly offset: number;
}
export interface TaskQueryRequest {
  readonly filter: TaskQueryFilter;
  readonly offset: number;
  readonly limit: number;
  readonly limits: ResponseBudgetLimits;
  readonly cursor: TaskQueryCursor | "start" | null;
}
const FILTER_KEYS = ["archiveFilter", "query", "searchMode", "projectId", "status", "updatedAfter", "updatedBefore", "detail"] as const;

function timestamp(value: string | undefined, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/u.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new RuntimeError("INVALID_INPUT", name + " must be an ISO timestamp with a timezone.", 400);
  }
  return new Date(value).toISOString();
}
function filter(input: TaskListQuery): TaskQueryFilter {
  const terms = boundedText(input.query, "Task search query", 256).split(/\s+/u).filter(Boolean);
  if (terms.length > 8) throw new RuntimeError("INVALID_INPUT", "Task search accepts at most eight whitespace-separated terms.", 400);
  const searchMode = input.searchMode ?? "literal";
  taskSearchPlan(terms.join(" "), searchMode);
  const detail = input.detail ?? "minimal";
  if (!["minimal", "summary", "full"].includes(detail)) throw new RuntimeError("INVALID_INPUT", "Task detail must be minimal, summary or full.", 400);
  const updatedAfter = timestamp(input.updatedAfter, "updatedAfter"), updatedBefore = timestamp(input.updatedBefore, "updatedBefore");
  if (updatedAfter !== undefined && updatedBefore !== undefined && updatedAfter > updatedBefore) {
    throw new RuntimeError("INVALID_INPUT", "updatedAfter must not be later than updatedBefore.", 400);
  }
  return {
    archiveFilter: normalizedTaskArchiveFilter(input.archiveFilter), query: [...new Set(terms)].join(" "), detail,
    ...(searchMode === "related" ? { searchMode } : {}),
    ...(input.projectId === undefined ? {} : { projectId: requiredText(input.projectId, "Project id", 128) }),
    ...(input.status === undefined ? {} : { status: validStatus(input.status, "queued") }),
    ...(updatedAfter === undefined ? {} : { updatedAfter }), ...(updatedBefore === undefined ? {} : { updatedBefore }),
  };
}
function budget(value: number | undefined, fallback: number, minimum: number, maximum: number, name: string): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < minimum || result > maximum) {
    throw new RuntimeError("INVALID_INPUT", name + " must be an integer from " + minimum + " to " + maximum + ".", 400);
  }
  return result;
}
export function taskQueryPrincipal(principalId: string): string {
  return createHash("sha256").update(principalId).digest("hex");
}
export function encodeTaskQueryCursor(cursor: TaskQueryCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}
function decodeCursor(value: string, principalId: string): TaskQueryCursor {
  try {
    if (value.length > 4096 || !/^[A-Za-z0-9_-]+$/u.test(value)) throw new Error();
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as TaskQueryCursor;
    if (parsed.version !== 1 || parsed.principal !== taskQueryPrincipal(principalId)
        || !Number.isSafeInteger(parsed.upperRowid) || parsed.upperRowid < 0
        || !Number.isSafeInteger(parsed.offset) || parsed.offset < 0 || parsed.filter === null || typeof parsed.filter !== "object"
        || parsed.after === null || typeof parsed.after !== "object"
        || typeof parsed.after.createdAt !== "string"
        || timestamp(parsed.after.createdAt, "cursor time") !== parsed.after.createdAt
        || requiredText(parsed.after.id, "Cursor task id", 128) !== parsed.after.id) throw new Error();
    const normalized = filter(parsed.filter);
    if (JSON.stringify(normalized) !== JSON.stringify(parsed.filter)) throw new Error();
    return { ...parsed, filter: normalized };
  } catch {
    throw new RuntimeError("INVALID_INPUT", "Task cursor is invalid or belongs to a different principal.", 400);
  }
}
export function taskQueryRequest(input: TaskListQuery, principalId: string): TaskQueryRequest {
  const cursor = input.cursor === undefined ? null : input.cursor === "start" ? "start" : decodeCursor(input.cursor, principalId);
  if (cursor !== null && input.offset !== undefined && input.offset !== 0) {
    throw new RuntimeError("INVALID_INPUT", "Cursor traversal cannot be combined with a nonzero offset.", 400);
  }
  let selected = filter(input);
  if (cursor !== null && cursor !== "start") {
    for (const key of FILTER_KEYS) {
      if (input[key] !== undefined && selected[key] !== cursor.filter[key]) {
        throw new RuntimeError("INVALID_INPUT", "Task cursor is bound to its original search filters and detail level.", 400);
      }
    }
    selected = cursor.filter;
  }
  return {
    filter: selected, cursor, offset: typeof cursor === "object" && cursor !== null ? cursor.offset : normalizedSnapshotOffset(input.offset),
    limit: normalizedSnapshotLimit(input.limit),
    limits: {
      maxBytes: budget(input.maxBytes, DEFAULT_RESPONSE_BUDGET.maxBytes, MIN_RESPONSE_BUDGET.maxBytes, MAX_RESPONSE_BUDGET.maxBytes, "maxBytes"),
      maxEstimatedTokens: budget(input.maxEstimatedTokens, DEFAULT_RESPONSE_BUDGET.maxEstimatedTokens, MIN_RESPONSE_BUDGET.maxEstimatedTokens, MAX_RESPONSE_BUDGET.maxEstimatedTokens, "maxEstimatedTokens"),
    },
  };
}

export function normalizedTaskArchiveFilter(value: unknown): DesktopTaskArchiveFilter {
  if (value === undefined) return "unarchived";
  if (value === "unarchived" || value === "archived" || value === "all") return value;
  throw new RuntimeError("INVALID_INPUT", "Task archive filter must be unarchived, archived or all.", 400);
}

/** Shared by MCP and explicit native history search; business activity never moves an unread row across this boundary. */
export function taskQueryTraversal(request: TaskQueryRequest, principalId: string, maximumRowid: number): TaskQueryCursor | null {
  if (request.cursor !== "start") return request.cursor;
  if (!Number.isSafeInteger(maximumRowid) || maximumRowid < 0) throw new RuntimeError("POLICY_DENIED", "Task traversal row boundary is unavailable.", 409);
  return { version: 1, principal: taskQueryPrincipal(principalId), filter: request.filter, upperRowid: maximumRowid, after: null, offset: 0 };
}
export function taskQueryBoundary(cursor: TaskQueryCursor | null): { sql: string; values: readonly SQLInputValue[] } {
  const after = cursor?.after;
  return after == null ? { sql: "", values: [] } : {
    sql: " AND (t.created_at < ? OR (t.created_at = ? AND t.id < ?))",
    values: [after.createdAt, after.createdAt, after.id],
  };
}
export function nextTaskQueryCursor(cursor: TaskQueryCursor | null, last: { created_at: string; id: string } | undefined, count: number): string | null {
  return cursor === null || last === undefined ? null : encodeTaskQueryCursor({
    ...cursor, after: { createdAt: last.created_at, id: last.id }, offset: cursor.offset + count,
  });
}
