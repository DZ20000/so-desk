import { useInfiniteQuery, type InfiniteData } from "@tanstack/react-query";
import type { DesktopTaskWorkspaceSearch, DesktopTaskWorkspaceSnapshot } from "../../../shared.js";
import { desktopApi } from "../../platform/bridge.js";
import { queryClient, queryKeys } from "../../state/query.js";
import { useRuntimeEpoch } from "../../state/runtime-state.js";
import { validateTaskListItemIntegrity } from "../../task-list-item-integrity.js";
import { readInEpoch, type TaskEntry } from "./queries.js";

export const WORKSPACE_HISTORY_PAGE_SIZE = 50;
export const workspaceHistoryKey = (epoch: number) => [...queryKeys.feature("task-organization", "workspace"), epoch] as const;

interface HistoryPage { readonly offset: number; readonly cursor?: string }
function assemblePages(data: InfiniteData<DesktopTaskWorkspaceSnapshot, HistoryPage>) {
  // revision also changes for unrelated heartbeats. Manual history pages are not one atomic snapshot.
  const entries = new Map<string, TaskEntry>();
  for (const page of data.pages) for (const project of page.projects) for (const task of project.tasks) {
    entries.set(task.id, { task, projectId: project.id, projectName: project.name, projectRoot: project.root });
  }
  return { ...data, entries: [...entries.values()] };
}

/** History is explicitly paged; it has no legacy 200/500-record or 64-page cutoff. */
export function useWorkspaceHistory(archiveFilter: "archived" | "all", active: boolean, search?: DesktopTaskWorkspaceSearch) {
  const epoch = useRuntimeEpoch();
  const key = [...workspaceHistoryKey(epoch), archiveFilter, search ?? null];
  const query = useInfiniteQuery({
    queryKey: key,
    enabled: active,
    initialPageParam: { offset: 0, ...(search ? { cursor: search.cursor ?? "start" } : {}) } as HistoryPage,
    queryFn: async ({ pageParam, signal }) => {
      const page = await readInEpoch({ epoch, signal },
        () => search === undefined ? desktopApi().getTaskWorkspace(pageParam.offset, WORKSPACE_HISTORY_PAGE_SIZE, archiveFilter)
          : desktopApi().getTaskWorkspace(0, WORKSPACE_HISTORY_PAGE_SIZE, archiveFilter, { ...search, cursor: pageParam.cursor! }));
      const tasks = page.projects.flatMap(project => project.tasks);
      const end = pageParam.offset + tasks.length;
      if (page.schemaVersion !== "scr.task-workspace/v1" || page.offset !== pageParam.offset ||
        !Number.isSafeInteger(page.limit) || page.limit < 0 || page.limit > WORKSPACE_HISTORY_PAGE_SIZE || tasks.length > page.limit ||
        !Number.isSafeInteger(page.totalTaskCount) || page.totalTaskCount < 0 ||
        (search ? page.order !== "created-desc" || !(page.nextCursor === null || typeof page.nextCursor === "string" && page.nextCursor.length > 0) ||
          page.nextCursor !== null && (tasks.length === 0 || page.nextOffset !== end)
          : end > page.totalTaskCount || (page.nextOffset === null ? end !== page.totalTaskCount : tasks.length === 0 || page.nextOffset !== end))) {
        throw new Error("Task history page did not advance safely.");
      }
      if (search && (page.search?.query !== search.query.trim() || page.search.searchMode !== (search.searchMode ?? "literal") ||
        tasks.some(task => task.searchMatch === undefined || task.matchEvidence === undefined))) {
        throw new Error("The runtime did not return the requested history search. Update or refresh the runtime.");
      }
      for (const task of tasks) validateTaskListItemIntegrity(task);
      return page;
    },
    getNextPageParam: page => search
      ? page.nextCursor == null ? undefined : { offset: page.offset + page.projects.reduce((n, project) => n + project.tasks.length, 0), cursor: page.nextCursor }
      : page.nextOffset === null ? undefined : { offset: page.nextOffset },
    select: assemblePages,
  });
  return {
    entries: query.data?.entries ?? [],
    projects: [...new Map(query.data?.pages.flatMap(page => page.projects.map(project => [project.id, project] as const)) ?? []).values()],
    total: query.data?.pages.at(-1)?.totalTaskCount ?? 0,
    loading: query.isPending,
    fetching: query.isFetching,
    error: query.error,
    hasMore: query.hasNextPage,
    loadMore: async () => { if (query.hasNextPage && !query.isFetching && query.error === null) await query.fetchNextPage(); },
    refresh: async () => { await queryClient.resetQueries({ queryKey: key, exact: true }); },
  };
}
