import { useRef, useState, type ReactElement, type ReactNode } from "react";
import { ApprovalsAuditPage } from "../../features/approvals/index.js";
import { BrowserPage, ComputerPage, PythonPage, TerminalPage, WorkflowsPage } from "../../features/developer/index.js";
import { OverviewPage } from "../../features/overview/index.js";
import { SettingsPage } from "../../features/settings/index.js";
import { TasksPage } from "../../features/tasks/index.js";
import type { Route, RouteId } from "../../state/router.js";
import { ScrollRegion } from "../../ui/index.js";

const ORDER: readonly RouteId[] = ["overview", "tasks", "approvals", "settings", "terminal", "python", "browser", "computer", "workflows"];
/** Pages that own their scrolling (conversation, task browser) instead of one page scroll region. */
const SELF_SCROLLING: ReadonlySet<RouteId> = new Set(["tasks"]);

function renderPage(route: Route, active: boolean, mode: "full" | "simple"): ReactNode {
  switch (route.id) {
    case "overview": return <OverviewPage active={active} mode={mode} />;
    case "tasks": return <TasksPage route={route} active={active} mode={mode} />;
    case "approvals": return <ApprovalsAuditPage route={route} active={active} />;
    case "settings": return <SettingsPage route={route} active={active} />;
    case "terminal": return <TerminalPage route={route} active={active} />;
    case "python": return <PythonPage active={active} />;
    case "browser": return <BrowserPage active={active} />;
    case "computer": return <ComputerPage active={active} />;
    case "workflows": return <WorkflowsPage active={active} />;
  }
}

/**
 * A page mounts on its first visit and then stays mounted. Inactive pages are hidden and inert, keep
 * their drafts, selection, scroll and in-flight locks, and receive active=false so they stop polling.
 */
function PageHost({ id, route, mode }: { readonly id: RouteId; readonly route: Route; readonly mode: "full" | "simple" }): ReactElement {
  const active = route.id === id;
  const last = useRef<Route>(route);
  if (active) last.current = route;
  const page = renderPage(last.current, active, mode);
  return (
    <div
      className="shell-route"
      data-route-host={id}
      data-route={id}
      data-testid={active ? "route-content" : undefined}
      hidden={!active}
      inert={!active}
    >
      {SELF_SCROLLING.has(id) ? page : (
        <ScrollRegion region={`page-${id}`} className="shell-page-scroll" data-handoff-scroll="">{page}</ScrollRegion>
      )}
    </div>
  );
}

export function RouteHost({ route, mode }: { readonly route: Route; readonly mode: "full" | "simple" }): ReactElement {
  const [visited, setVisited] = useState<ReadonlySet<RouteId>>(() => new Set([route.id]));
  if (!visited.has(route.id)) setVisited(new Set([...visited, route.id]));
  return (
    <>
      {ORDER.filter((id) => id === route.id || visited.has(id)).map((id) => <PageHost key={id} id={id} route={route} mode={mode} />)}
    </>
  );
}
