import type { ReactElement } from "react";
import type { Route, SettingsSection } from "../../state/router.js";
import { navigate } from "../../state/router.js";
import { Tabs, TabList, Tab, TabPanel } from "../../ui/index.js";
import { AppearanceSettings } from "./appearance.js";
import { SecuritySettings } from "./security.js";
import { DiagnosticsSettings } from "./diagnostics.js";
import { useSettingsT } from "./messages.js";
import "./settings.css";

export function SettingsPage({ route, active }: { route: Extract<Route, { id: "settings" }>; active: boolean }): ReactElement {
  const t = useSettingsT();
  return <section className="settings-page" data-testid="settings-page">
    <Tabs selectedKey={route.section} onSelectionChange={section => navigate({ ...route, section: section as SettingsSection })}>
      <TabList aria-label={t("appearance")} size="page">
        {(["appearance", "security", "diagnostics"] as const).map(section =>
          <Tab key={section} id={section} data-testid={"settings-tab-" + section}>{t(section)}</Tab>)}
      </TabList>
      <TabPanel id="appearance" shouldForceMount className="settings-tab-panel">
        <AppearanceSettings active={active && route.section === "appearance"} workspaceId={route.workspaceId} />
      </TabPanel>
      <TabPanel id="security" shouldForceMount className="settings-tab-panel">
        <SecuritySettings active={active && route.section === "security"} workspaceId={route.workspaceId} />
      </TabPanel>
      <TabPanel id="diagnostics" shouldForceMount className="settings-tab-panel">
        <DiagnosticsSettings active={active && route.section === "diagnostics"} workspaceId={route.workspaceId} />
      </TabPanel>
    </Tabs>
  </section>;
}
