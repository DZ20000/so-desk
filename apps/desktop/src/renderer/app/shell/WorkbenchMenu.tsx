import type { ReactElement } from "react";
import { Button, Menu, MenuItem, MenuTrigger, Popover, SubmenuTrigger } from "react-aria-components";
import { intents, type Route, type ToolRouteId } from "../../state/router.js";
import { setExperienceMode } from "../../state/ui-settings.js";
import { notify } from "../../state/notify.js";
import { Icon } from "../../ui/index.js";
import { useShellT } from "./messages.js";
import { useSidebarT } from "./sidebar-messages.js";

const tools: readonly ToolRouteId[] = ["terminal", "python", "browser", "computer", "workflows"];

export function WorkbenchMenu({ route, compact }: {readonly route: Route; readonly compact: boolean}): ReactElement {
  const t = useShellT(); const s = useSidebarT();
  const companion = () => {
    if (route.id !== "overview" && !(route.id === "tasks" && route.taskId !== undefined)) intents.openOverview();
    void setExperienceMode("simple").catch(() => notify({tone: "error", message: t("shell.simple.failed")}));
  };
  return <MenuTrigger>
    <Button aria-label={s("sidebar.appMenu")} className="shell-application-trigger" data-testid="shell-menu">
      {compact ? <Icon name="more"/> : <>{t("shell.brand")}<Icon name="chevron-down"/></>}
    </Button>
    <Popover className="sv-popover sv-menu-popover" placement="bottom start" offset={4}>
      <Menu className="sv-menu" aria-label={s("sidebar.appMenu")}>
        <MenuItem className="sv-menu-item" id="overview" data-testid="nav-overview" onAction={()=>intents.openOverview()}>{t("shell.nav.overview")}</MenuItem>
        <MenuItem className="sv-menu-item" id="approvals" data-testid="nav-approvals" onAction={()=>intents.openApprovals("approvals")}>{t("shell.nav.approvals")}</MenuItem>
        <MenuItem className="sv-menu-item" id="history" data-testid="sidebar-all-conversations" onAction={()=>intents.openTasksBrowser()}>{s("sidebar.allConversations")}</MenuItem>
        <SubmenuTrigger>
          <MenuItem className="sv-menu-item" id="tools" data-testid="nav-developer-toggle" textValue={t("shell.nav.developer")}>
            {t("shell.nav.developer")}<Icon name="chevron-right"/>
          </MenuItem>
          <Popover className="sv-popover sv-menu-popover">
            <Menu className="sv-menu" aria-label={t("shell.nav.developer")}>
              {tools.map(id=><MenuItem key={id} id={id} data-testid={`nav-${id}`} className="sv-menu-item" onAction={()=>intents.openTool(id)}>{t(`shell.nav.${id}`)}</MenuItem>)}
            </Menu>
          </Popover>
        </SubmenuTrigger>
        <MenuItem className="sv-menu-item" id="companion" data-testid="enter-simple" onAction={companion}>{s("sidebar.companion")}</MenuItem>
        <MenuItem className="sv-menu-item" id="settings" data-testid="nav-settings" onAction={()=>intents.openSettings()}>{t("shell.nav.settings")}</MenuItem>
      </Menu>
    </Popover>
  </MenuTrigger>;
}
