import { taskMatchesBoardLane } from "../../task-board-model.js";
import { taskBusinessUpdatedAt } from "./model.js";
import type { TaskEntry } from "./queries.js";
import { taskInBrowseWindow } from "./task-time.js";
import type { BrowserFilters } from "./ui-state.js";

/** A saved project name may itself be a path; the root stays available in project details. */
export function shortProjectName(name: string): string {
  return /^(?:[a-z]:[\\/]|[\\/])/iu.test(name) ? name.replace(/[\\/]+$/u, "").split(/[\\/]/u).at(-1) || name : name;
}

export function filterBrowserEntries(entries: readonly TaskEntry[], filters: BrowserFilters,
  collapsed: Readonly<Record<string, true>>, now = Date.now()): readonly TaskEntry[] {
  const text = filters.search.trim().toLocaleLowerCase();
  return entries.filter(({ task, projectId, projectName, projectRoot }) =>
    (filters.projectId === "all" || filters.projectId === projectId)
    && (filters.category === "all" || filters.category === task.category)
    && (filters.lane === "collapsed" ? collapsed[task.id] === true : filters.lane === "recent"
      ? collapsed[task.id] !== true && taskInBrowseWindow(task, now)
      : taskMatchesBoardLane(task, filters.lane, now) && (filters.lane === "all" || collapsed[task.id] !== true))
    && (filters.lane !== "attention" || taskInBrowseWindow(task, now))
    && (text === "" || [task.id, task.title, task.currentStep, projectName, projectRoot]
      .some(value => value.toLocaleLowerCase().includes(text))))
    .sort((a, b) => businessTime(b) - businessTime(a) || a.task.id.localeCompare(b.task.id));
}

function businessTime(entry: TaskEntry): number {
  const at = Date.parse(taskBusinessUpdatedAt(entry.task) ?? "");
  return Number.isFinite(at) ? at : -Infinity;
}

export function browserDay(at: string | null): string {
  if (at === null) return "unknown";
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return "unknown";
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

export function browserGroups(entries: readonly TaskEntry[], byDay: boolean): readonly {
  readonly id: string; readonly entries: readonly TaskEntry[]; readonly first: TaskEntry;
}[] {
  const groups = new Map<string, TaskEntry[]>();
  for (const entry of entries) {
    const key = byDay ? browserDay(taskBusinessUpdatedAt(entry.task)) : entry.projectId;
    const group = groups.get(key);
    if (group) group.push(entry); else groups.set(key, [entry]);
  }
  return [...groups].map(([id, values]) => ({ id, entries: values, first: values[0]! }));
}
