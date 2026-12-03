import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import type { DesktopTaskCategory } from "../../../shared.js";
import { formatDateTime, useLocale, useNow } from "../../i18n/index.js";
import { readFeatureState, useFeatureState, writeFeatureState } from "../../state/feature-state.js";
import { notify } from "../../state/notify.js";
import { intents, useCurrentConversation } from "../../state/router.js";
import { Button, EmptyState, Icon, IconButton, InfoBar, MenuButton, ScrollRegion, SearchField, Segmented, Select, Skeleton, Tab, TabList, TabPanel, Tabs, rovingListKeyDown } from "../../ui/index.js";
import { useTaskBrowserT } from "./browser-messages.js";
import { useBrowserViewT } from "./browser-view-messages.js";
import { browserDay, browserGroups, filterBrowserEntries, shortProjectName } from "./browser-view-model.js";
import { openProjectPermissions, ProjectWorkspaceDialog, type ProjectRef } from "./ProjectWorkspaceDialog.js";
import { useTaskWorkspace, type TaskEntry } from "./queries.js";
import { useWorkspaceHistory } from "./workspace-history-query.js";
import { SearchEvidence } from "./SearchEvidence.js";
import { useTaskSearchT } from "./search-messages.js";
import { TaskRow } from "./TaskRow.js";
import { TaskOrganization, type TaskOrganizationView } from "./TaskOrganization.js";
import { useTaskOrganizationT } from "./organization-messages.js";
import { setTaskCollapsed, useCollapsedTasks } from "./task-visibility.js";
import { DEFAULT_BROWSER_FILTERS, LANES, setPlanSheet, showInspectorTab, TASK_SEARCH_MAX_LENGTH, useBrowserFilters, useTaskOrganization, type BrowserFilters } from "./ui-state.js";
import "./task-browser.css";

const CATEGORIES: readonly DesktopTaskCategory[] = ["development", "testing", "build", "research", "maintenance", "automation", "other"];
const SCROLL_KEY = "tasks:browser:scroll";
const FOCUS_KEY = "tasks:browser:last-opened";

/** The real Tasks / Runs navigation is shared by both browser surfaces. */
export function TaskBrowserViews({ view, fetching, onRefresh, actions, children }: {
  readonly view: "tasks" | "runs"; readonly fetching: boolean;
  readonly onRefresh: () => void; readonly actions?: ReactNode; readonly children: ReactNode;
}): ReactElement {
  const t = useTaskBrowserT();
  return <Tabs className="tasks-browser-views" selectedKey={view}
    onSelectionChange={next => { if (next === "runs") intents.openRuns(); else intents.openTasksBrowser(); }}>
    <TabList aria-label={t("tasks.browser.view")} end={<span className="tasks-browser-view-actions">
      {actions}
      <IconButton icon="sync" label={t("tasks.browser.refresh")} busy={fetching} onPress={onRefresh}
        data-testid={view === "tasks" ? "task-refresh" : "all-runs-refresh"} />
    </span>}>
      <Tab id="tasks" data-testid="tasks-view-tasks">{t("tasks.browser.tasks")}</Tab>
      <Tab id="runs" data-testid="tasks-view-runs">{t("tasks.browser.runs")}</Tab>
    </TabList>
    <TabPanel id={view} className="tasks-browser-panel">{children}</TabPanel>
  </Tabs>;
}

export function TaskBrowser({ active, mode }: { readonly active: boolean; readonly mode: "full" | "simple" }): ReactElement {
  const t = useTaskBrowserT(); const e = useBrowserViewT(); const organizationT = useTaskOrganizationT(); useLocale();
  const cachedWorkspace = useTaskWorkspace(); const searchT = useTaskSearchT();
  const [filters, setFilters] = useBrowserFilters();
  const [organizing, setOrganizing] = useTaskOrganization();
  const [organizationView, setOrganizationView] = useFeatureState<TaskOrganizationView>("tasks:browser:organization-view", "local");
  const [advanced, setAdvanced] = useFeatureState("tasks:browser:advanced", false);
  const search = organizing ? "" : filters.search.trim(), searching = search !== "";
  const searchResults = useWorkspaceHistory("all", active && searching, searching ? { query: search, searchMode: "related" } : undefined);
  const workspace = searching ? searchResults : cachedWorkspace;
  const collapsed = useCollapsedTasks();
  const now = useNow(5000);
  const [project, setProject] = useState<ProjectRef | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const alive = useRef(active);
  const permissionRequest = useRef(0);
  const [lastOpened, setLastOpened] = useFeatureState<string | null>(FOCUS_KEY, null);
  const currentConversationId = useCurrentConversation();
  useEffect(() => {
    alive.current = active;
    return () => { alive.current = false; permissionRequest.current += 1; };
  }, [active]);
  useLayoutEffect(() => {
    if (!active || workspace.loading) return;
    const region = scrollRef.current;
    if (region === null) return;
    region.scrollTop = readFeatureState<number>(SCROLL_KEY) ?? 0;
    const id = currentConversationId ?? readFeatureState<string | null>(FOCUS_KEY);
    if (id) [...region.querySelectorAll<HTMLButtonElement>('[data-testid="task-entry"]')]
      .find(item => item.dataset.taskId === id)?.focus({ preventScroll: true });
    const save = () => { if (region.clientHeight > 0) writeFeatureState(SCROLL_KEY, region.scrollTop); };
    region.addEventListener("scroll", save, { passive: true });
    return () => region.removeEventListener("scroll", save);
  }, [active, workspace.loading, currentConversationId]);
  const update = (patch: Partial<BrowserFilters>) => {
    writeFeatureState(SCROLL_KEY, 0);
    if (scrollRef.current !== null) scrollRef.current.scrollTop = 0;
    setFilters(patch);
  };
  const projects = searching ? searchResults.projects : cachedWorkspace.snapshot?.projects ?? [];
  const visible = useMemo(() => filterBrowserEntries(workspace.entries, searching ? { ...filters, search: "", lane: filters.lane === "recent" ? "all" : filters.lane } : filters, collapsed, now), [workspace.entries, filters, collapsed, now, searching]);
  const byDay = filters.lane === "recent" && !organizing && !searching;
  const groups = useMemo(() => browserGroups(visible, byDay), [visible, byDay]);
  const today = browserDay(new Date(now).toISOString());
  const yesterday = new Date(now); yesterday.setDate(yesterday.getDate() - 1);
  const dayLabel = (day: string) => day === today ? e("browser.today") : day === browserDay(yesterday.toISOString())
    ? e("browser.yesterday") : day === "unknown" ? e("browser.unknownDate") : formatDateTime(day + "T12:00:00", "date");
  const category = CATEGORIES.find(value => value === filters.category);
  const filtered = filters.search.trim() !== "" || filters.projectId !== "all" || filters.category !== "all";
  const range = searching && filters.lane === "recent" ? "all" : filters.lane === "recent" || filters.lane === "collapsed" ? filters.lane : "all";
  const activeFilters = Number(!["recent", "all", "collapsed"].includes(filters.lane)) + Number(filters.projectId !== "all") + Number(filters.category !== "all");
  const open = (entry: TaskEntry) => {
    writeFeatureState(SCROLL_KEY, scrollRef.current?.scrollTop ?? 0);
    setLastOpened(entry.task.id);
    intents.openTask(entry.task.id);
  };
  const openPlan = (entry: TaskEntry) => {
    open(entry);
    if (mode === "simple") setPlanSheet(entry.task.id, true); else showInspectorTab(entry.task.id, "plan");
  };
  const collapse = (entry: TaskEntry, next: boolean) => {
    const focused = document.activeElement;
    try {
      setTaskCollapsed(entry.task.id, next);
      notify({ tone: "info", message: t(next ? "tasks.organize.saved" : "tasks.organize.restored") });
      if (!next && filters.lane === "collapsed") window.requestAnimationFrame(() => {
        if (focused !== null && !focused.isConnected && document.activeElement === document.body) {
          (scrollRef.current?.querySelector<HTMLElement>('[data-testid="task-organize-toggle"]')
            ?? document.querySelector<HTMLElement>('[data-testid="task-organize-all"], [data-testid="task-range-all"]'))?.focus({ preventScroll: true });
        }
      });
    } catch { notify({ tone: "error", message: t("tasks.organize.saveFailed") }); }
  };
  const row = (entry: TaskEntry) => <div role="listitem" key={entry.task.id} className="tasks-browser-item">
    <TaskRow entry={entry} variant="list" showProject={byDay}
      selected={entry.task.id === (currentConversationId ?? lastOpened)} onOpen={open} onOpenPlan={openPlan} />
    {searching && <SearchEvidence task={entry.task} />}
    {organizing || filters.lane === "collapsed" ? <div className="tasks-organize-action">
      <span>{t(collapsed[entry.task.id] === true ? "tasks.organize.restoreHint" : "tasks.organize.collapseHint")}</span>
      <Button size="sm" variant="secondary" onPress={() => collapse(entry, collapsed[entry.task.id] !== true)}
        data-testid="task-organize-toggle" data-task-id={entry.task.id}>
        {t(collapsed[entry.task.id] === true ? "tasks.organize.restore" : "tasks.organize.collapse")}
      </Button>
    </div> : collapsed[entry.task.id] === true ? <span className="tasks-collapsed-label">{t("tasks.organize.collapsedLabel")}</span> : null}
  </div>;
  const collapsedCount = workspace.entries.filter(entry => collapsed[entry.task.id] === true).length;
  const projectAction = (ref: ProjectRef, action: string) => {
    if (action === "directory") { setProject(ref); return; }
    if (action !== "permissions") return;
    const request = ++permissionRequest.current;
    void openProjectPermissions(ref.id,
      () => { if (alive.current && request === permissionRequest.current) notify({ tone: "info", message: t("tasks.browser.permissionsInactive") }); },
      workspaceId => { if (alive.current && request === permissionRequest.current) intents.openSettings("security", workspaceId); });
  };
  const projectOptions = [{ value: "all", label: t("tasks.browser.allProjects") },
    ...projects.map(item => ({ value: item.id, label: shortProjectName(item.name) }))];
  if (filters.projectId !== "all" && !projects.some(item => item.id === filters.projectId)) projectOptions.push({ value: filters.projectId, label: filters.projectId });
  return <section className="tasks-browser" data-testid="task-browser" data-mode={mode} hidden={!active} inert={!active}>
    {/* The window title already names this page; a heading appears only for the organizing mode. */}
    {organizing && <header className="tasks-browser-header">
      <h2>{t("tasks.organize.title")}</h2>
      <Button size="sm" variant="ghost" onPress={() => { setOrganizing(false); setOrganizationView("local"); update(DEFAULT_BROWSER_FILTERS); }}
        data-testid="task-organize-done">{t("tasks.organize.done")}</Button>
    </header>}
    <TaskBrowserViews view="tasks" fetching={workspace.fetching} onRefresh={() => { void workspace.refresh(); }}
      actions={organizing ? null : <Button size="sm" variant="ghost" data-testid="task-organize-start"
        onPress={() => { setOrganizing(true); setOrganizationView("local"); update({ ...DEFAULT_BROWSER_FILTERS, lane: "all" }); }}>{t("tasks.organize.start")}</Button>}>
      {organizing && <div className="tasks-organization-nav"><Segmented label={t("tasks.organize.filter")} value={organizationView}
        options={[
          { value: "local", label: organizationT("organization.local"), testId: "task-organization-local" },
          { value: "archive", label: organizationT("organization.archive"), testId: "task-organization-archive" },
          { value: "history", label: organizationT("organization.history"), testId: "task-organization-history" },
        ]} onChange={view => {
          setOrganizationView(view);
          if (view === "archive" && filters.projectId === "all" && projects.length === 1) update({ projectId: projects[0]!.id });
        }} /></div>}
      {organizing && organizationView !== "local"
        ? <TaskOrganization view={organizationView} active={active} projects={projects} projectId={filters.projectId} onProjectChange={projectId => update({ projectId })} />
        : <>
      <div className="tasks-browser-range">
        {organizing ? <Segmented label={t("tasks.organize.filter")} value={range === "collapsed" ? "collapsed" : "all"}
          options={[{ value: "all", label: t("tasks.organize.all", { count: workspace.entries.length }), testId: "task-organize-all" },
            { value: "collapsed", label: t("tasks.organize.collapsed", { count: collapsedCount }), testId: "task-organize-collapsed" }]}
          onChange={lane => update({ ...DEFAULT_BROWSER_FILTERS, lane })} />
          : <Segmented label={t("tasks.browser.view")} value={range} options={[
            { value: "recent", label: e("browser.recent"), testId: "task-range-recent" },
            { value: "all", label: e("browser.all"), testId: "task-range-all" },
            { value: "collapsed", label: e("browser.collapsed", { count: collapsedCount }), testId: "task-range-collapsed" },
          ]} onChange={lane => update({ lane })}/>}
        <SearchField className="tasks-browser-search" label={t("tasks.browser.search")} placeholder={t("tasks.browser.search")}
          value={filters.search} maxLength={TASK_SEARCH_MAX_LENGTH} onChange={search => update({ search, ...(search.trim() !== "" && filters.lane === "recent" ? { lane: "all" } : {}) })} data-testid="task-search" />
        {!organizing && <Button size="sm" variant="ghost" onPress={() => setAdvanced(!advanced)} aria-expanded={advanced}
          aria-controls="task-browser-advanced" data-testid="task-more-filters" icon="filter">{e("browser.filters")}{activeFilters > 0 ? " · " + activeFilters : null}</Button>}
      </div>
      {!organizing && advanced && <div className="tasks-browser-toolbar" id="task-browser-advanced">
        <Select className="tasks-browser-lane" label={t("tasks.browser.lane")} labelHidden value={filters.lane}
          options={LANES.map(value => ({ value, label: value === "recent" ? e("browser.recent") : t(`tasks.lane.${value}`) }))}
          onChange={lane => update({ lane })} testId="task-status-filter" />
        <Select className="tasks-browser-project" label={t("tasks.browser.project")} labelHidden value={filters.projectId}
          options={projectOptions} onChange={projectId => update({ projectId })} testId="task-project-filter" />
        <MenuButton label={category === undefined ? t("tasks.browser.category") : t(`tasks.category.${category}`)} icon="filter" data-testid="task-filter-menu"
          items={[{ id: "category:all", label: t("tasks.browser.allCategories") },
            ...CATEGORIES.map(value => ({ id: `category:${value}`, label: t(`tasks.category.${value}`), icon: filters.category === value ? "check" as const : undefined })),
            { id: "clear", label: t("tasks.browser.clear") }]}
          onAction={id => { if (id === "clear") update(DEFAULT_BROWSER_FILTERS); else if (id.startsWith("category:")) update({ category: id.slice(9) }); }} />
      </div>}
      {organizing && <p className="tasks-organize-note">{t("tasks.organize.note")}</p>}
      {searching && <p className="tasks-organize-note" data-testid="task-search-scope">{searchT("search.scope")}</p>}
      {workspace.error !== null && <InfoBar tone="error" className="tasks-browser-error">
        {searching ? searchT("search.failed") : t(workspace.entries.length === 0 ? "tasks.browser.unavailableEmpty" : "tasks.browser.unavailable")}
      </InfoBar>}
      <ScrollRegion region="task-list" className="tasks-browser-scroll" scrollRef={scrollRef}>
        <div data-testid="task-list" role="list" aria-label={t("tasks.browser.list")} aria-busy={workspace.loading} onKeyDown={rovingListKeyDown}>
          {workspace.loading && <Skeleton lines={5}/>}
          {groups.map(({ id, first, entries }) => <div className="tasks-project" role="listitem" key={id} data-project-id={byDay ? undefined : first.projectId}>
            <header className="tasks-project-header">
              {!byDay && <Icon name="code"/>}
              <h3 className="tasks-project-title sv-truncate">{byDay ? dayLabel(id) : shortProjectName(first.projectName)}</h3>
              {!byDay && <><span className="tasks-project-count sv-tabular">{entries.length}</span>
                <MenuButton label={t("tasks.browser.projectMenu")} size="sm" data-testid="task-project-actions" data-project-id={first.projectId}
                  items={[{ id: "directory", label: t("tasks.browser.workingDirectory") }, { id: "permissions", label: t("tasks.browser.permissions"), icon: "shield" }]}
                  onAction={action => projectAction({ id: first.projectId, name: shortProjectName(first.projectName) }, action)} /></>}
            </header>
            <div className="tasks-project-rows" role="list" aria-label={byDay ? dayLabel(id) : shortProjectName(first.projectName)}>{entries.map(row)}</div>
          </div>)}
        </div>
        {!workspace.loading && workspace.error === null && visible.length === 0 && <EmptyState icon="chat"
          title={byDay && !filtered ? e("browser.recentEmpty") : t(workspace.entries.length === 0 && !filtered ? "tasks.browser.none" : "tasks.browser.noMatch")}
          action={<Button onPress={() => update(byDay && !filtered ? { ...DEFAULT_BROWSER_FILTERS, lane: "all" } : DEFAULT_BROWSER_FILTERS)}>
            {byDay && !filtered ? e("browser.browseAll") : t("tasks.browser.clear")}</Button>}/>}
        {searching && searchResults.hasMore && <Button size="sm" variant="ghost" data-testid="task-search-more"
          busy={searchResults.fetching} isDisabled={searchResults.error !== null} onPress={() => { void searchResults.loadMore(); }}>{searchT("search.more")}</Button>}
        <p className="tasks-browser-note" data-testid="task-browser-footer">
          {searching ? searchT("search.count", { visible: visible.length, loaded: workspace.entries.length, total: searchResults.total })
            : e(byDay ? "browser.recentCount" : "browser.count", { visible: visible.length, total: workspace.entries.length })}
        </p>
      </ScrollRegion>
      </>}
    </TaskBrowserViews>
    {project !== null && active && <ProjectWorkspaceDialog key={project.id} project={project} onClose={() => setProject(null)}/>}
  </section>;
}
