import { useEffect, useState, type ReactElement } from "react";
import { Button as AriaButton } from "react-aria-components";
import type { DesktopApprovalOpenResult } from "../../../shared.js";
import { usePendingApprovals, openApprovalRequest } from "../../state/approvals.js";
import { useActionLock, useFeatureState } from "../../state/feature-state.js";
import { Button, EmptyState, InfoBar, LevelChip, Skeleton } from "../../ui/index.js";
import { useApprovalT } from "./messages.js";
import { approvalRisk, remainingParts, remainingSeconds } from "./model.js";

function useApprovalClock(active: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { if (!active) return; setNow(Date.now()); const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, [active]);
  return now;
}
export function PendingApprovals({ active }: { active: boolean }): ReactElement {
  const t = useApprovalT(); const pending = usePendingApprovals({ active }); const now = useApprovalClock(active);
  const lock = useActionLock("approvals:open");
  const [feedback, setFeedback] = useFeatureState<{ result: DesktopApprovalOpenResult | "error"; requestId: string } | null>("approvals:open-feedback", null);
  const open = (requestId: string) => {
    void lock.run(async () => {
      setFeedback(null);
      try { const result = await openApprovalRequest(requestId); setFeedback({ result, requestId }); }
      catch { setFeedback({ result: "error", requestId }); }
      finally { await pending.refresh().catch(() => undefined); }
    });
  };
  const countdown = (expiresAt: string): string => {
    const seconds = remainingSeconds(expiresAt, now);
    if (seconds === null) return t("unknownExpiry");
    const parts = remainingParts(seconds);
    return parts.kind === "clock" ? parts.value : parts.kind === "hours" ? t("hoursRemaining", { hours: parts.hours, minutes: parts.minutes }) : t(parts.kind);
  };
  return <div className="approvals-content">
    <div className="approvals-section-header"><div><h2 className="approvals-section-title">{t("waiting")}</h2><p className="approvals-secondary">{t("guidance")}</p></div>
      <Button variant="ghost" icon="sync" onPress={() => { void pending.refresh(); }}>{t("refresh")}</Button></div>
    {pending.available === false && <InfoBar tone="warning">{t("readFailed")}</InfoBar>}
    {feedback && <div role={active ? "status" : undefined} data-testid="approvals-open-feedback" data-result={feedback.result} data-request-id={feedback.requestId}>
      <InfoBar tone={feedback.result === "opened" ? "success" : feedback.result === "queued" ? "info" : "warning"}>
        {t(feedback.result === "opened" ? "opened" : feedback.result === "queued" ? "queuedFeedback" : feedback.result === "error" ? "openFailed" : "unavailable")}
      </InfoBar></div>}
    {pending.approvals === null ? <Skeleton lines={3} /> : pending.approvals.length === 0 && pending.available !== false ? <EmptyState icon="shield" title={t("noApprovals")} /> :
      <ul className="approvals-requests" data-testid="approval-list">
        {(pending.approvals ?? []).map(request => <li key={request.id}>
          <AriaButton className="approvals-request" data-testid="approval-entry" data-request-id={request.id} data-risk={approvalRisk(request)}
            isDisabled={lock.locked || remainingSeconds(request.expiresAt, now) === 0} onPress={() => open(request.id)} aria-label={t("viewRequest", { tool: request.toolName })}>
            <span className="approvals-request-facts">
              <span className="approvals-requester">{request.context?.requesterId ?? t("unknownRequester")}</span>
              <span className="approvals-target">{request.context?.target.value ?? request.toolName}</span>
              {request.context?.workspaceId && <span className="approvals-secondary">{request.context.workspaceId}</span>}
            </span>
            <span className="approvals-request-meta">
              <span className="approvals-risk-label">{request.context && <LevelChip level={request.context.permissionLevel === "consequential" ? "L3" : request.context.permissionLevel === "workspace" ? "L2" : "L1"} />}{t(approvalRisk(request))}</span>
              <time className="approvals-countdown" dateTime={request.expiresAt} title={request.expiresAt}>{countdown(request.expiresAt)}</time>
            </span>
            <span className="approvals-request-action">{t(request.phase === "queued" ? "queued" : "view")}</span>
          </AriaButton>
        </li>)}
      </ul>}
    <p className="approvals-secondary">{t("deadlineHint")}</p>
  </div>;
}
