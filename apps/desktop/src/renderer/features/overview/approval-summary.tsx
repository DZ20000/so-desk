import { useEffect, useState, type ReactElement } from "react";
import { Button as AriaButton } from "react-aria-components";
import type { DesktopApprovalOpenResult } from "../../../shared.js";
import { openApprovalRequest, usePendingApprovals } from "../../state/approvals.js";
import { useActionLock, useFeatureState } from "../../state/feature-state.js";
import { readRuntimeEpoch, useRuntimeEpoch } from "../../state/runtime-state.js";
import { intents } from "../../state/router.js";
import { Button, Icon, InfoBar } from "../../ui/index.js";
import { approvalRisk, remainingParts, remainingSeconds } from "../approvals/model.js";
import { useOverviewT } from "./messages.js";

export function OverviewApprovals({ active }: { active: boolean }): ReactElement | null {
  const t = useOverviewT();
  const pending = usePendingApprovals({ active });
  const epoch = useRuntimeEpoch();
  const lock = useActionLock("approvals:open");
  const [feedback, setFeedback] = useFeatureState<DesktopApprovalOpenResult | "error" | null>("overview:approval-feedback:" + epoch, null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  const requests = (pending.approvals ?? []).filter(request => remainingSeconds(request.expiresAt, now) !== 0);
  const open = (requestId: string): void => {
    void lock.run(async () => {
      setFeedback(null);
      try {
        const result = await openApprovalRequest(requestId);
        if (readRuntimeEpoch() === epoch) setFeedback(result);
      } catch {
        if (readRuntimeEpoch() === epoch) setFeedback("error");
      }
    });
  };
  const countdown = (expiresAt: string): string => {
    const seconds = remainingSeconds(expiresAt, now);
    if (seconds === null) return t("overview.unknownExpiry");
    const parts = remainingParts(seconds);
    return parts.kind === "clock" ? parts.value : parts.kind === "hours"
      ? t("overview.hoursRemaining", { hours: parts.hours, minutes: parts.minutes })
      : t(parts.kind === "expired" ? "overview.expired" : "overview.overDay");
  };
  if (pending.available === true && requests.length === 0 && feedback === null) return null;
  return <section className="overview-approvals" aria-label={pending.available === false ? t("overview.approvalsUnavailable") : t("overview.approvals", { count: requests.length })}>
    {pending.available === false
      ? <InfoBar tone="warning" action={<Button variant="ghost" onPress={() => { void pending.refresh(); }}>{t("overview.retry")}</Button>}>{t("overview.approvalsUnavailable")}</InfoBar>
      : pending.available === null ? <p className="overview-secondary">{t("overview.approvalsLoading")}</p> : null}
    {requests.length > 0 && <>
      <Button variant="ghost" className="overview-approvals-link" onPress={() => intents.openApprovals("approvals")} data-testid="overview-pending-approvals">
        {t("overview.approvals", { count: requests.length })}
      </Button>
      <ul className="overview-approval-list">
        {requests.slice(0, 3).map(request => <li key={request.id}>
          <AriaButton className="overview-approval-row" data-testid="approval-entry" data-request-id={request.id}
            data-risk={approvalRisk(request)} isDisabled={lock.locked} onPress={() => open(request.id)}
            aria-label={t("overview.reviewRequest", { title: request.title || request.toolName })}>
            <Icon name="warning"/>
            <span className="overview-approval-copy">
              <strong className="overview-approval-title">{request.title || request.toolName}</strong>
              <span className="overview-secondary overview-truncate">{[approvalRisk(request) === "destructive" ? t("overview.destructive") : approvalRisk(request) === "handoff" ? t("overview.administrator") : null, request.context?.requesterId ?? t("overview.unknownRequester"), request.context?.workspaceId].filter(Boolean).join(" · ")}</span>
            </span>
            <time className="overview-approval-time sv-tabular" dateTime={request.expiresAt} title={request.expiresAt}>{countdown(request.expiresAt)}</time>
            <span className="overview-approval-action">{t(request.phase === "queued" ? "overview.queued" : "overview.review")}</span>
          </AriaButton>
        </li>)}
      </ul>
    </>}
    {feedback && <div role={active ? "status" : undefined} data-testid="overview-approval-feedback" data-result={feedback}>
      <InfoBar tone={feedback === "opened" ? "success" : feedback === "queued" ? "info" : "warning"}>
        {t(feedback === "opened" ? "overview.opened" : feedback === "queued" ? "overview.queuedFeedback" : feedback === "unavailable" ? "overview.openUnavailable" : "overview.openFailed")}
      </InfoBar>
    </div>}
  </section>;
}
