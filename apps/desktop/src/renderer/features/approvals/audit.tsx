import type { ReactElement } from "react";
import { useQuery } from "@tanstack/react-query";
import { GridList, GridListItem } from "react-aria-components";
import type { DesktopAuditReceipt } from "../../../shared.js";
import { desktopApi } from "../../platform/bridge.js";
import { copyText } from "../../platform/clipboard.js";
import { useFeatureState } from "../../state/feature-state.js";
import { queryKeys, usePollingInterval } from "../../state/query.js";
import { Button, Drawer, EmptyState, InfoBar, SearchField, Select, Skeleton } from "../../ui/index.js";
import { formatDateTime } from "../../i18n/index.js";
import { filterReceipts, type AuditOutcome } from "./model.js";
import { useApprovalT } from "./messages.js";

export function AuditReceipts({ active }: { active: boolean }): ReactElement {
  const t = useApprovalT();
  const [search, setSearch] = useFeatureState("approvals:audit-search", "");
  const [outcome, setOutcome] = useFeatureState<AuditOutcome>("approvals:audit-outcome", "all");
  const [selected, setSelected] = useFeatureState<DesktopAuditReceipt | null>("approvals:audit-detail", null);
  const [copyFeedback, setCopyFeedback] = useFeatureState<string | null>("approvals:audit-copy", null);
  const query = useQuery({ queryKey: queryKeys.audit(100), queryFn: () => desktopApi().getAuditReceipts(100), enabled: active,
    refetchInterval: usePollingInterval(active) });
  const receipts = filterReceipts(query.data ?? [], search, outcome);
  const outcomeText = (value: string): string => ["succeeded", "denied", "failed"].includes(value) ? t(value as "succeeded") : value;
  return <div className="approvals-content">
    <div className="approvals-audit-toolbar">
      <SearchField label={t("search")} value={search} onChange={setSearch} placeholder={t("searchHint")} data-testid="audit-search" />
      <Select label={t("outcome")} labelHidden value={outcome} onChange={setOutcome} testId="audit-outcome"
        options={(["all", "succeeded", "denied", "failed"] as const).map(value => ({ value, label: t(value) }))} />
      <Button variant="ghost" icon="sync" busy={query.isFetching} onPress={() => { void query.refetch(); }}>{t("refresh")}</Button>
    </div>
    {query.isError && <InfoBar tone="warning">{t("auditFailed")}</InfoBar>}
    {query.isPending ? <Skeleton lines={4} /> : receipts.length === 0 ? <EmptyState title={t("noReceipts")} /> :
      <GridList className="approvals-audit-list" aria-label={t("recent")} selectionMode="none" items={receipts}
        onAction={id => { const record = receipts.find(item => item.id === id); if (record) { setSelected(record); setCopyFeedback(null); } }}>
        {record => <GridListItem id={record.id} className="approvals-audit-row" textValue={record.relativePath ?? record.operation}
          data-testid="audit-entry" data-receipt-id={record.id}>
          <div className="approvals-audit-primary"><span className="approvals-target">{record.relativePath ?? record.operation}</span>
            <span className="approvals-outcome" data-outcome={record.outcome}>{outcomeText(record.outcome)}</span></div>
          <span className="approvals-secondary"><time dateTime={record.occurredAt} title={record.occurredAt}>{formatDateTime(record.occurredAt)}</time> · {record.toolName} · {record.operation}</span>
        </GridListItem>}
      </GridList>}
    <div className="approvals-audit-footer"><span className="approvals-secondary">{t("auditNote")}</span><span className="approvals-secondary">{t("records", { count: receipts.length })}</span></div>
    <Drawer title={t("details")} isOpen={selected !== null && active} onOpenChange={open => { if (!open) setSelected(null); }}
      footer={<><Button variant="ghost" icon="copy" onPress={() => { if (selected) void copyText(selected.id).then(ok => setCopyFeedback(t(ok ? "copied" : "copyFailed"))); }}>{t("copy")}</Button>
        <Button onPress={() => setSelected(null)}>{t("close")}</Button></>}>
      {selected && <div data-testid="audit-detail" data-receipt-id={selected.id}>
        <dl className="approvals-detail-facts">
          {([
            ["receiptId", selected.id], ["outcome", outcomeText(selected.outcome)], ["target", selected.relativePath],
            ["tool", selected.toolName], ["operation", selected.operation], ["requester", selected.principalId], ["workspace", selected.workspaceId],
            ["time", formatDateTime(selected.occurredAt)], ["beforeHash", selected.beforeSha256], ["afterHash", selected.afterSha256], ["errorCode", selected.errorCode],
          ] as const).filter(([, value]) => value !== null).map(([key, value]) =>
            <div className="approvals-detail-fact" key={key}><dt>{t(key)}</dt><dd title={key === "time" ? selected.occurredAt : undefined}>{value}</dd></div>)}
        </dl>
        {copyFeedback && <div role="status"><InfoBar tone="info">{copyFeedback}</InfoBar></div>}
      </div>}
    </Drawer>
  </div>;
}
