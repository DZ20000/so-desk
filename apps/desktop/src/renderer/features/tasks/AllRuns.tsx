import { useLayoutEffect, useMemo, useRef, type ReactElement } from "react";
import type { DesktopRunState, DesktopRunSummary } from "../../../shared.js";
import { defineMessages } from "../../i18n/index.js";
import { readFeatureState, useFeatureState, writeFeatureState } from "../../state/feature-state.js";
import { intents } from "../../state/router.js";
import { useRuns } from "../../state/runs.js";
import { runTaskId } from "../../task-run-scope.js";
import { Button, EmptyState, InfoBar, ScrollRegion, SearchField, Select, Skeleton } from "../../ui/index.js";
import { useTaskBrowserT } from "./browser-messages.js";
import { shortProjectName } from "./browser-view-model.js";
import { useTaskWorkspace } from "./queries.js";
import { RunDetail, RunList, RunsEmpty } from "./Runs.js";
import { TaskBrowserViews } from "./TaskBrowser.js";
import "./all-runs.css";

const messages = defineMessages({
  "tasks.runs.search": { en: "Search by tool or task", "zh-CN": "按工具或任务搜索" },
  "tasks.runs.status": { en: "Status", "zh-CN": "状态" },
  "tasks.runs.allStates": { en: "All statuses", "zh-CN": "全部状态" },
  "tasks.runs.unassociated": { en: "Unassociated run", "zh-CN": "未关联任务的运行" },
  "tasks.runs.taskId": { en: "Task {id}", "zh-CN": "任务 {id}" },
  "tasks.runs.noMatch": { en: "No runs match these filters.", "zh-CN": "没有符合筛选条件的运行记录。" },
  "tasks.runs.output": { en: "Run output", "zh-CN": "运行输出" },
  "tasks.runs.bounded": { en: "Showing up to the latest {count} runs in this workspace.", "zh-CN": "显示此工作区最近最多 {count} 条运行记录。" },
});
const STATES: readonly DesktopRunState[] = ["queued", "running", "succeeded", "failed", "cancelled", "timed-out", "interrupted"];
const LIMIT = 100;
interface RunFilters { readonly search: string; readonly projectId: string; readonly state: "all" | DesktopRunState }
const INITIAL: RunFilters = { search: "", projectId: "all", state: "all" };
const SCROLL_KEY = "tasks:runs:scroll";

export function AllRuns({ active, runId }: { readonly active: boolean; readonly runId?: string }): ReactElement {
  const t = useTaskBrowserT();
  const m = messages.useT();
  const query = useRuns({ active, limit: LIMIT });
  const workspace = useTaskWorkspace();
  const [filters, setFilters] = useFeatureState<RunFilters>("tasks:runs:filters", INITIAL);
  const scrollRef = useRef<HTMLDivElement>(null);
  const runs = query.data ?? [];
  const tasks = useMemo(() => new Map(workspace.entries.map((entry) => [entry.task.id, entry])), [workspace.entries]);
  const taskFor = (run: DesktopRunSummary) => { const id = runTaskId(run); return id === null ? undefined : tasks.get(id); };
  const visible = runs.filter((run) => {
    const entry = taskFor(run);
    const text = filters.search.trim().toLocaleLowerCase();
    return (filters.state === "all" || run.state === filters.state)
      && (filters.projectId === "all" || (filters.projectId === "unassociated" ? runTaskId(run) === null : entry?.projectId === filters.projectId))
      && (text.length === 0 || [run.id, run.label, run.kind, runTaskId(run) ?? "", entry?.task.title ?? "", entry?.projectName ?? ""]
        .some((value) => value.toLocaleLowerCase().includes(text)));
  });
  const selected = runId === undefined ? undefined : runs.find((run) => run.id === runId);
  /** Only the run's own task ID associates it: exact current task → project; no ID → Unassociated; unknown ID → Task {id}. */
  const associationFor = (run: DesktopRunSummary): string => {
    const id = runTaskId(run);
    if (id === null) return m("tasks.runs.unassociated");
    const name = tasks.get(id)?.projectName;
    return name === undefined ? m("tasks.runs.taskId", { id }) : shortProjectName(name);
  };
  const associationLabel = selected === undefined ? null : associationFor(selected);
  const update = (patch: Partial<RunFilters>) => {
    writeFeatureState(SCROLL_KEY, 0);
    if (scrollRef.current !== null) scrollRef.current.scrollTop = 0;
    setFilters((previous) => ({ ...previous, ...patch }));
  };
  useLayoutEffect(() => {
    if (!active || query.isPending) return;
    const region = scrollRef.current;
    if (region === null) return;
    region.scrollTop = readFeatureState<number>(SCROLL_KEY) ?? 0;
    const save = () => { if (region.clientHeight > 0) writeFeatureState(SCROLL_KEY, region.scrollTop); };
    region.addEventListener("scroll", save, { passive: true });
    return () => region.removeEventListener("scroll", save);
  }, [active, query.isPending]);
  const projectOptions = [{ value: "all", label: t("tasks.browser.allProjects") },
    ...(workspace.snapshot?.projects ?? []).map((project) => ({ value: project.id, label: shortProjectName(project.name) })),
    { value: "unassociated", label: m("tasks.runs.unassociated") }];
  if (!projectOptions.some((option) => option.value === filters.projectId)) projectOptions.push({ value: filters.projectId, label: filters.projectId });
  return (
    <section className="all-runs" data-testid="all-runs" hidden={!active} inert={!active}>
      <TaskBrowserViews view="runs" fetching={query.isFetching} onRefresh={() => { void query.refetch(); }}>
        <div className="all-runs-toolbar">
          <SearchField className="all-runs-search" label={m("tasks.runs.search")} placeholder={m("tasks.runs.search")}
            value={filters.search} onChange={(search) => update({ search })} data-testid="all-runs-search" />
          <Select className="all-runs-filter" label={t("tasks.browser.project")} labelHidden value={filters.projectId}
            options={projectOptions} onChange={(projectId) => update({ projectId })} testId="all-runs-project-filter" />
          <Select className="all-runs-filter" label={m("tasks.runs.status")} labelHidden value={filters.state}
            options={[{ value: "all" as const, label: m("tasks.runs.allStates") }, ...STATES.map((state) => ({ value: state, label: t(`tasks.runs.state.${state}`) }))]}
            onChange={(state) => update({ state })} testId="all-runs-status-filter" />
        </div>
        {query.isError && runs.length > 0 ? <InfoBar tone="error">{t("tasks.runs.failed")}</InfoBar> : null}
        {workspace.error !== null && filters.projectId !== "all" && filters.projectId !== "unassociated"
          ? <InfoBar tone="error">{t("tasks.browser.unavailable")}</InfoBar> : null}
        <div className="all-runs-body" data-detail={runId !== undefined}>
          <ScrollRegion region="all-runs-list" className="all-runs-list-scroll" scrollRef={scrollRef}>
            <div data-testid="all-runs-list" aria-busy={query.isPending}>
              {query.isPending ? <Skeleton lines={4} /> : null}
              <RunList runs={visible} selectedId={runId ?? null} label={t("tasks.runs.label")} contextForRun={associationFor} onOpen={(id) => {
                writeFeatureState(SCROLL_KEY, scrollRef.current?.scrollTop ?? 0); intents.openRun(id);
              }} />
              {!query.isPending && runs.length === 0 ? <RunsEmpty failed={query.isError} /> : null}
              {!query.isPending && runs.length > 0 && visible.length === 0 ? <EmptyState icon="history" title={m("tasks.runs.noMatch")}
                action={<Button onPress={() => update(INITIAL)}>{t("tasks.browser.clear")}</Button>} /> : null}
            </div>
          </ScrollRegion>
          {runId !== undefined ? <section className="all-runs-detail" data-testid="all-runs-detail" data-run-id={runId} aria-label={m("tasks.runs.output")}>
            <header className="all-runs-detail-heading"><h2>{m("tasks.runs.output")}</h2>
              {associationLabel === null ? null : <span className="sv-truncate" title={associationLabel}>{associationLabel}</span>}
            </header>
            <RunDetail key={runId} runId={runId} active={active} showTaskLink />
          </section> : visible.length > 0 ? <p className="all-runs-select">{t("tasks.runs.select")}</p> : null}
        </div>
        {runs.length >= LIMIT ? <p className="all-runs-note">{m("tasks.runs.bounded", { count: LIMIT })}</p> : null}
      </TaskBrowserViews>
    </section>
  );
}
