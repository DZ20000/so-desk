import { useEffect, useId, useLayoutEffect, useMemo, useRef, type ReactElement, type RefObject } from "react";
import { useTaskWorkspace, type TaskEntry } from "../../features/tasks/queries.js";
import { readFeatureState, useFeatureState, writeFeatureState } from "../../state/feature-state.js";
import { notify } from "../../state/notify.js";
import type { Route } from "../../state/router.js";
import { Icon, rovingListKeyDown } from "../../ui/index.js";
import { useShellT } from "./messages.js";
import { useSidebarT } from "./sidebar-messages.js";
import { setTaskPinned, useSidebarPreferences } from "./sidebar-preferences.js";
import { SidebarTaskRow } from "./SidebarTaskRow.js";
import { sidebarAgentActivityAt } from "./sidebar-activity.js";

interface Props {
  readonly route: Route;
  readonly workspace: ReturnType<typeof useTaskWorkspace>;
  readonly onOpen: (entry: TaskEntry) => void;
  readonly recentRef: RefObject<HTMLHeadingElement | null>;
}
/** Complete navigation uses the existing paged snapshot, independently of Home's activity buckets. */
export function SidebarConversations({ route, workspace, onOpen, recentRef }: Props): ReactElement {
  const t = useSidebarT(); const shell = useShellT(); const id = useId();
  const { pinnedTaskIds } = useSidebarPreferences();
  const [projectsOpen, setProjectsOpen] = useFeatureState("shell:project-group-open", false);
  const [expanded, setExpanded] = useFeatureState<readonly string[]>("shell:expanded-projects", []);
  const root = useRef<HTMLDivElement>(null);
  const focusAfterPin = useRef<string | null>(null);
  const { pinned, recent, grouped, count } = useMemo(() => {
    const conversations = workspace.entries.filter(entry => entry.task.source !== "inferred" && entry.task.archivedAt == null).sort((a, b) => {
      const at = Date.parse(sidebarAgentActivityAt(a.task) ?? ""), bt = Date.parse(sidebarAgentActivityAt(b.task) ?? "");
      return (Number.isFinite(bt) ? bt : -Infinity) - (Number.isFinite(at) ? at : -Infinity) || a.task.id.localeCompare(b.task.id);
    });
    const byId = new Map(conversations.map(entry => [entry.task.id, entry]));
    const pinned = pinnedTaskIds.flatMap(taskId => { const entry = byId.get(taskId); return entry === undefined ? [] : [entry]; });
    const pinIds = new Set(pinnedTaskIds);
    const recent = conversations.filter(entry => !pinIds.has(entry.task.id));
    const grouped = new Map<string, TaskEntry[]>();
    for (const entry of conversations) {
      const group = grouped.get(entry.projectId);
      if (group) group.push(entry); else grouped.set(entry.projectId, [entry]);
    }
    return { pinned, recent, grouped, count: conversations.length };
  }, [workspace.entries, pinnedTaskIds]);
  const projects = useMemo(() => [...(workspace.snapshot?.projects ?? [])]
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)), [workspace.snapshot]);
  useLayoutEffect(() => {
    if (root.current) root.current.scrollTop = readFeatureState<number>("shell:conversation-scroll") ?? 0;
  }, []);
  useEffect(() => {
    const taskId = focusAfterPin.current;
    if (taskId === null) return;
    focusAfterPin.current = null;
    [...(root.current?.querySelectorAll<HTMLElement>('[data-testid="task-entry"]') ?? [])]
      .find(row => row.dataset.taskId === taskId)?.focus();
  }, [pinnedTaskIds]);
  const pin = (taskId: string, value: boolean) => {
    try { focusAfterPin.current = taskId; setTaskPinned(taskId, value); }
    catch { focusAfterPin.current = null; notify({ tone: "error", message: t("sidebar.saveFailed") }); }
  };
  const row = (entry: TaskEntry, pinned: boolean, compact = false) => <SidebarTaskRow key={entry.task.id} entry={entry}
    currentId={route.id === "tasks" ? route.taskId : undefined} pinned={pinned} compact={compact} onOpen={onOpen} onPin={pin}/>;
  return <div ref={root} className="shell-live-scroll" data-testid="sidebar-live-tasks" onKeyDown={rovingListKeyDown}
    onScroll={event => writeFeatureState("shell:conversation-scroll", event.currentTarget.scrollTop)}>
    {pinned.length > 0 && <section className="shell-conversation-group" aria-labelledby={id + "-pinned"} data-testid="sidebar-pinned">
      <header className="shell-section-header"><h2 className="shell-section-title" id={id + "-pinned"}>{t("sidebar.pinned")}</h2></header>
      <div className="shell-live-list" role="list">{pinned.map(entry => row(entry, true))}</div>
    </section>}
    <section className="shell-conversation-group" aria-labelledby={id + "-projects"} data-testid="sidebar-projects">
      <h2 className="shell-section-title" id={id + "-projects"}>
        <button type="button" className="sv-row shell-project-group-toggle" data-roving-item=""
          aria-expanded={projectsOpen} aria-controls={id + "-project-list"} onClick={() => setProjectsOpen(open => !open)}>
          <span>{t("sidebar.projects")}</span><Icon name={projectsOpen ? "chevron-down" : "chevron-right"}/>
        </button>
      </h2>
      <div id={id + "-project-list"} hidden={!projectsOpen} className="shell-live-list" role="list">{projects.map(project => {
        const isOpen = expanded.includes(project.id);
        const tasks = grouped.get(project.id) ?? [];
        const groupId = id + "-project-" + project.id;
        return <div role="listitem" key={project.id}>
        <button type="button" className="sv-row shell-project-item" data-testid="sidebar-project" data-project-id={project.id} data-roving-item=""
          title={project.root} aria-expanded={isOpen} aria-controls={groupId}
          onClick={() => setExpanded(ids => ids.includes(project.id) ? ids.filter(key => key !== project.id) : [...ids, project.id])}>
          <Icon name={isOpen ? "chevron-down" : "chevron-right"}/><span className="sv-truncate">{project.name}</span>
        </button>
        <div id={groupId} hidden={!isOpen} role="list" aria-label={project.name}>
          {isOpen && tasks.map(entry => row(entry, pinnedTaskIds.includes(entry.task.id), true))}
          {isOpen && tasks.length === 0 && <p className="shell-live-note">{t("sidebar.emptyProject")}</p>}
        </div>
      </div>; })}</div>
    </section>
    <section className="shell-conversation-group" aria-labelledby={id + "-recent"} data-testid="sidebar-recent">
      <header className="shell-section-header">
        <h2 ref={recentRef} tabIndex={-1} className="shell-section-title" id={id + "-recent"} data-testid="sidebar-current-count" data-count={count}>{t("sidebar.recent")}</h2>
      </header>
      <div className="shell-live-list" role="list">{recent.map(entry => row(entry, false))}</div>
      {count === 0 && (workspace.loading || workspace.error !== null) && <p className="shell-live-note">
        {workspace.loading ? shell("shell.live.loading") : shell("shell.live.unavailable")}
      </p>}
    </section>
  </div>;
}
