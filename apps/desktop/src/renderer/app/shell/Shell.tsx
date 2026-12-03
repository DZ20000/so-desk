import { useEffect, type CSSProperties, type ReactElement } from "react";
import { ConnectionDrawers } from "../../features/connections/index.js";
import { useTaskWorkspace } from "../../features/tasks/queries.js";
import { BatchTaskSendDialog } from "../../features/tasks/BatchTaskSendDialog.js";
import { observeTasks } from "../../features/tasks/unread.js";
import { usePendingApprovals } from "../../state/approvals.js";
import { useRoute } from "../../state/router.js";
import { useUiSettings } from "../../state/ui-settings.js";
import { ToastRegion } from "../../ui/index.js";
import { ApprovalStrip } from "./ApprovalStrip.js";
import { Band } from "./Band.js";
import { RouteHost } from "./RouteHost.js";
import { useNarrowWindow, useShellShortcuts } from "./shortcuts.js";
import { Sidebar } from "./Sidebar.js";
import { useSidebarWidth } from "./SidebarResizeHandle.js";
import { MIN_SIDEBAR_WIDTH, SIDEBAR_CONTENT_RESERVE } from "./sidebar-preferences.js";
import { TaskJump } from "./TaskJump.js";
import "./shell.css";

/**
 * Application frame: title band, sidebar (Full) and one content plane. The shell owns the single
 * polling subscription for tasks and approvals that every page shares.
 */
export function Shell(): ReactElement {
  const route = useRoute();
  const sidebarWidth = useSidebarWidth();
  const { saved, layoutPreview } = useUiSettings();
  const mode = layoutPreview ?? saved.experienceMode;
  const narrow = useNarrowWindow();
  const rail = mode === "full" && (saved.sidebarCollapsed || narrow);
  usePendingApprovals({ owner: true });
  const workspace = useTaskWorkspace({ owner: true });
  useEffect(() => { observeTasks(workspace.entries.map((entry) => entry.task)); }, [workspace.entries]);
  useShellShortcuts();
  return (
    <div
      className="shell"
      style={{ "--sidebar-w": `min(${sidebarWidth.width}px, max(${MIN_SIDEBAR_WIDTH}px, calc(100vw - ${SIDEBAR_CONTENT_RESERVE}px)))` } as CSSProperties}
      data-testid="app-root"
      data-ui-mode={mode}
      data-sidebar-collapsed={String(rail)}
      data-sidebar-auto-collapsed={String(mode === "full" && narrow)}
      data-sidebar-preference={saved.sidebarCollapsed ? "collapsed" : "expanded"}
    >
      <Band route={route} mode={mode} rail={rail} />
      <div className="shell-body">
        {mode === "full" ? <Sidebar route={route} rail={rail} resize={sidebarWidth}/> : null}
        <main className="shell-main">
          <ApprovalStrip route={route} mode={mode} />
          <div className="shell-routes">
            <RouteHost route={route} mode={mode} />
          </div>
        </main>
      </div>
      <ConnectionDrawers />
      <TaskJump />
      <BatchTaskSendDialog entries={workspace.entries} />
      <ToastRegion />
    </div>
  );
}
