import type { ReactElement } from "react";
import type { Route } from "../../state/router.js";
import { navigate } from "../../state/router.js";
import { Tabs, TabList, Tab, TabPanel } from "../../ui/index.js";
import { useApprovalT } from "./messages.js";
import { PendingApprovals } from "./pending.js";
import { AuditReceipts } from "./audit.js";
import "./approvals.css";

export function ApprovalsAuditPage({ route, active }: { route: Extract<Route, { id: "approvals" }>; active: boolean }): ReactElement {
  const t = useApprovalT();
  return <section className="approvals-page">
    <Tabs selectedKey={route.tab} onSelectionChange={key => navigate({ id: "approvals", tab: key === "audit" ? "audit" : "approvals" })}>
      <TabList aria-label={t("pending")} size="page">
        <Tab id="approvals" data-testid="approvals-tab-pending">{t("pending")}</Tab>
        <Tab id="audit" data-testid="approvals-tab-audit">{t("audit")}</Tab>
      </TabList>
      <TabPanel id="approvals" shouldForceMount><PendingApprovals active={active && route.tab === "approvals"} /></TabPanel>
      <TabPanel id="audit" shouldForceMount><AuditReceipts active={active && route.tab === "audit"} /></TabPanel>
    </Tabs>
  </section>;
}
