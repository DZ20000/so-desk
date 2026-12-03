import { useEffect, useRef, type ReactElement } from "react";
import { ConnectionStatusButton } from "../../features/connections/index.js";
import { TaskBandContext } from "../../features/tasks/index.js";
import { TaskWindowBandContext } from "../../features/tasks/BandContext.js";
import { useLocale } from "../../i18n/index.js";
import { isTaskWindow } from "../../platform/window-context.js";
import { windowChrome } from "../../platform/bridge.js";
import { notify } from "../../state/notify.js";
import type { Route } from "../../state/router.js";
import { setExperienceMode, setLayoutPreference, useUiSettings } from "../../state/ui-settings.js";
import { Icon, IconButton } from "../../ui/index.js";
import { createWindowChromeController } from "../../window-chrome.js";
import { useShellT } from "./messages.js";
import { WorkbenchMenu } from "./WorkbenchMenu.js";

type ShellT = ReturnType<typeof useShellT>;

function pageTitle(route: Route, t: ShellT): string {
  switch (route.id) {
    case "overview": return t("shell.title.overview");
    case "tasks": return route.view === "runs" ? t("shell.title.runs") : t("shell.title.tasks");
    case "approvals": return t("shell.title.approvals");
    case "settings": return t("shell.title.settings");
    case "terminal": return t("shell.nav.terminal");
    case "python": return t("shell.nav.python");
    case "browser": return t("shell.nav.browser");
    case "computer": return t("shell.nav.computer");
    case "workflows": return t("shell.nav.workflows");
  }
}

/** Custom title bar: drag region, context title and actions, connection status and window controls. */
export function Band({ route, mode, rail }: { readonly route: Route; readonly mode: "full" | "simple"; readonly rail: boolean }): ReactElement {
  const t = useShellT();
  const locale = useLocale();
  const { saved } = useUiSettings();
  const chrome = windowChrome();
  const taskWindow = isTaskWindow();
  const dragRef = useRef<HTMLElement>(null);
  const minimizeRef = useRef<HTMLButtonElement>(null);
  const maximizeRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const [drag, minimize, maximize, close] = [dragRef.current, minimizeRef.current, maximizeRef.current, closeRef.current];
    if (chrome === null || drag === null || minimize === null || maximize === null || close === null) return undefined;
    const controller = createWindowChromeController({
      api: chrome, dragRegion: drag, minimize, maximize, close,
      labels: { maximize: t("shell.window.maximize"), restore: t("shell.window.restore") },
      onError: () => notify({ tone: "error", message: t("shell.window.failed") }),
    });
    void controller.refresh();
    return () => controller.destroy();
  }, [chrome, locale, t]);

  const inTask = route.id === "tasks" && route.view === "tasks" && route.taskId !== undefined;
  const toggleSidebar = () => {
    void setLayoutPreference({ sidebarCollapsed: !saved.sidebarCollapsed }).catch(() => notify({ tone: "error", message: t("shell.sidebar.saveFailed") }));
  };
  const exitSimple = () => {
    void setExperienceMode("full").catch(() => notify({ tone: "error", message: t("shell.simple.failed") }));
  };

  return (
    <header ref={dragRef} className="shell-band" data-testid="window-drag-region" data-mode={mode}>
      {mode === "full" ? (
        <div className="shell-band-lead" data-rail={rail}>
          <WorkbenchMenu route={route} compact={rail}/>
          <IconButton
            icon="panel-right"
            className="shell-sidebar-toggle"
            size="sm"
            label={rail ? t("shell.sidebar.expand") : t("shell.sidebar.collapse")}
            data-testid="sidebar-toggle"
            pressed={saved.sidebarCollapsed}
            onPress={toggleSidebar}
          />
        </div>
      ) : null}
      <div className="shell-band-context">
        {mode === "simple" && !taskWindow ? <h1 className="shell-band-title">{t("shell.simple.title")}</h1>
          : inTask ? taskWindow ? <TaskWindowBandContext taskId={route.taskId!} /> : <TaskBandContext taskId={route.taskId!} mode={mode} />
            : <h1 className="shell-band-title sv-truncate">{pageTitle(route, t)}</h1>}
      </div>
      <div className="shell-band-actions">
        {taskWindow ? null : <ConnectionStatusButton compact={mode === "simple"} />}
        {mode === "simple" && !taskWindow ? <IconButton icon="home" size="sm" label={t("shell.simple.exit")} data-testid="exit-simple" onPress={exitSimple} /> : null}
      </div>
      {chrome === null ? null : (
        <div className="shell-window-controls">
          <button ref={minimizeRef} type="button" className="shell-caption" data-testid="window-minimize" aria-label={t("shell.window.minimize")} title={t("shell.window.minimize")}>
            <Icon name="minimize" />
          </button>
          <button ref={maximizeRef} type="button" className="shell-caption" data-testid="window-maximize-restore" aria-label={t("shell.window.maximize")} hidden={mode === "simple" && !taskWindow}>
            <Icon name="maximize" className="shell-caption-maximize" />
            <Icon name="restore" className="shell-caption-restore" />
          </button>
          <button ref={closeRef} type="button" className="shell-caption" data-kind="close" data-testid="window-close" aria-label={t("shell.window.close")} title={t("shell.window.close")}>
            <Icon name="dismiss" />
          </button>
        </div>
      )}
    </header>
  );
}
