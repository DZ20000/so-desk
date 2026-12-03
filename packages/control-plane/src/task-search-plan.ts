import type { SQLInputValue } from "node:sqlite";
import type { TaskSearchEvidence, TaskSearchMatch, TaskSearchMode } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";
import { taskHistorySourcesSql } from "./task-merged-history.js";
import type { TaskStatementCache } from "./task-statement-cache.js";

export interface TaskSearchPlan {
  readonly mode: TaskSearchMode;
  readonly literalTerms: readonly string[];
  readonly terms: readonly string[];
  readonly minimumMatches: number;
}
export interface TaskSearchDocument { readonly id: string; readonly title: string; readonly summary: string }
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const searchFillers = new Set(["请", "请问", "帮我", "帮", "我", "一下", "查找", "搜索", "查", "找", "关于", "相关", "的", "了", "和", "与"]);
const lower = (value: string) => value.replace(/[A-Z]/gu, character => character.toLowerCase());

export function taskSearchPlan(query: string, mode: TaskSearchMode = "literal"): TaskSearchPlan {
  const literalTerms = [...new Set(query.split(/\s+/u).filter(Boolean))];
  if (mode !== "literal" && mode !== "related") throw new RuntimeError("INVALID_INPUT", "Unknown Task search mode.", 400);
  const words = mode === "literal" ? literalTerms : [...segmenter.segment(query)]
    .filter(item => item.isWordLike && !searchFillers.has(item.segment)).map(item => item.segment);
  const terms = [...new Set(words.length ? words : literalTerms)];
  if (terms.length > 32) throw new RuntimeError("INVALID_INPUT", "Task related search accepts at most 32 meaningful words.", 400);
  return { mode, literalTerms, terms, minimumMatches: mode === "literal" || terms.length < 3
    ? terms.length : Math.ceil(terms.length * 2 / 3) };
}

function termSql(term: string): { sql: string; values: SQLInputValue[] } {
  return {
    sql: "(instr(lower(t.title), lower(?)) > 0 OR instr(lower(t.summary), lower(?)) > 0 OR EXISTS (" +
      taskHistorySourcesSql("t.id") +
      " SELECT 1 FROM task_messages m JOIN history h ON h.id = m.task_id WHERE instr(lower(m.content), lower(?)) > 0))",
    values: [term, term, term],
  };
}

/** This predicate never supplies authorization; callers retain their principal/project/archive fences. */
export function taskSearchWhere(plan: TaskSearchPlan): { sql: string; values: SQLInputValue[] } {
  if (!plan.literalTerms.length) return { sql: "1", values: [] };
  const literals = plan.literalTerms.map(termSql);
  const literalSql = literals.map(item => item.sql).join(" AND ");
  const literalValues = literals.flatMap(item => item.values);
  if (plan.mode === "literal" || (plan.minimumMatches === plan.terms.length && plan.terms.join(" ") === plan.literalTerms.join(" "))) {
    return { sql: "(" + literalSql + ")", values: literalValues };
  }
  const terms = plan.terms.map(termSql);
  const score = terms.map(item => "CASE WHEN " + item.sql + " THEN 1 ELSE 0 END").join(" + ");
  return { sql: "((" + literalSql + ") OR (" + score + ") >= ?)",
    values: [...literalValues, ...terms.flatMap(item => item.values), plan.minimumMatches] };
}

function excerpt(value: string, term: string): { excerpt: string; truncated: boolean } {
  const found = lower(value).indexOf(lower(term)), start = Math.max(0, found - 40);
  const end = Math.min(value.length, start + 160);
  const text = value.slice(start, end).replace(/^[\uDC00-\uDFFF]/u, "").replace(/[\uD800-\uDBFF]$/u, "");
  return { excerpt: text, truncated: start > 0 || end < value.length };
}
function termEvidence(statements: TaskStatementCache, row: TaskSearchDocument, term: string): TaskSearchEvidence | null {
  for (const field of ["title", "summary"] as const) {
    if (lower(row[field]).includes(lower(term))) return { field, term, ...excerpt(row[field], term) };
  }
  const hit = statements.prepare(taskHistorySourcesSql() +
    " SELECT m.task_id, m.sequence, substr(m.content, max(1, instr(lower(m.content), lower(?)) - 40), 161) AS excerpt, " +
    "length(m.content) AS length, instr(lower(m.content), lower(?)) AS position FROM task_messages m " +
    "JOIN history h ON h.id = m.task_id WHERE instr(lower(m.content), lower(?)) > 0 " +
    "ORDER BY m.created_at DESC, m.task_id DESC, m.sequence DESC, m.id DESC LIMIT 1")
    .get(row.id, row.id, term, term, term) as { task_id: string; sequence: number; excerpt: string; length: number; position: number } | undefined;
  if (!hit) return null;
  const text = [...hit.excerpt].slice(0, 160).join("");
  return { field: "message", term, excerpt: text, truncated: hit.position > 41 || hit.length > [...text].length,
    sourceTaskId: hit.task_id, messageSequence: hit.sequence };
}

export function taskSearchEvidence(statements: TaskStatementCache, row: TaskSearchDocument, plan: TaskSearchPlan):
  { matchEvidence: readonly TaskSearchEvidence[]; searchMatch: TaskSearchMatch } {
  const exact = plan.literalTerms.map(term => termEvidence(statements, row, term));
  if (exact.every((hit): hit is TaskSearchEvidence => hit !== null)) {
    return { matchEvidence: exact, searchMatch: { kind: "literal", matchedTerms: plan.literalTerms, unmatchedTerms: [] } };
  }
  const hits = plan.terms.map(term => termEvidence(statements, row, term));
  return { matchEvidence: hits.filter((hit): hit is TaskSearchEvidence => hit !== null),
    searchMatch: { kind: "related", matchedTerms: plan.terms.filter((_, i) => hits[i] !== null),
      unmatchedTerms: plan.terms.filter((_, i) => hits[i] === null) } };
}
