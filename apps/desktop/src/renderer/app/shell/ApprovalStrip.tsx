import { useState, type ReactElement } from "react";
import type { DesktopPendingApproval } from "../../../shared.js";
import { approvalRisk, remainingParts, remainingSeconds } from "../../features/approvals/model.js";
import { formatDateTime, useNow } from "../../i18n/index.js";
import { openApprovalRequest, usePendingApprovals } from "../../state/approvals.js";
import { notify } from "../../state/notify.js";
import { intents, type Route } from "../../state/router.js";
import { Button, Icon } from "../../ui/index.js";
import { useShellT } from "./messages.js";

type ShellT = ReturnType<typeof useShellT>;

export function remainingLabel(expiresAt: string, now: number, t: ShellT): string {
  const seconds = remainingSeconds(expiresAt, now);
  if (seconds === null) return "";
  const parts = remainingParts(seconds);
  switch (parts.kind) {
    case "expired": return t("shell.strip.expired");
    case "overDay": return t("shell.strip.overDay");
    case "hours": return t("shell.strip.hours", { hours: parts.hours, minutes: String(parts.minutes).padStart(2, "0") });
    case "clock": return parts.value;
  }
}

/** Opens the trusted approval window and reports its real outcome; the main window never decides. */
export async function reviewApproval(request: DesktopPendingApproval, t: ShellT): Promise<void> {
  try {
    const result = await openApprovalRequest(request.id);
    if (result === "queued") notify({ tone: "info", message: t("shell.strip.waiting") });
    else if (result === "unavailable") notify({ tone: "warning", message: t("shell.strip.unavailable") });
  } catch (error) {
    notify({ tone: "error", message: t("shell.strip.failed"), detail: error instanceof Error ? error.message : undefined });
  }
}

/** Live (unexpired) requests, active first; shown on every page except Overview, which lists them itself. */
export function liveApprovals(approvals: readonly DesktopPendingApproval[] | null, now: number): readonly DesktopPendingApproval[] {
  return (approvals ?? [])
    .filter((request) => Date.parse(request.expiresAt) > now)
    .sort((left, right) => (left.phase === right.phase ? 0 : left.phase === "active" ? -1 : 1));
}

export function ApprovalStrip({ route, mode }: { readonly route: Route; readonly mode: "full" | "simple" }): ReactElement | null {
  const t = useShellT();
  const now = useNow(1000);
  const pending = usePendingApprovals();
  const [busy, setBusy] = useState(false);
  const live = liveApprovals(pending.approvals, now);
  if (live.length === 0 || (mode === "full" && route.id === "overview")) return null;
  const first = live[0]!;
  const queued = live.length - 1;
  const review = () => {
    if (busy) return;
    setBusy(true);
    void reviewApproval(first, t).finally(() => setBusy(false));
  };
  return (
    <section className="shell-strip" aria-label={t("shell.strip.label")} data-risk={approvalRisk(first)} data-testid="approval-strip">
      <Icon name="warning" className="shell-strip-icon" />
      <button type="button" className="shell-strip-count" onClick={() => intents.openApprovals("approvals")}>
        {t("shell.strip.count", { count: live.length })}
      </button>
      <span className="shell-strip-separator" aria-hidden="true">·</span>
      <span className="shell-strip-title sv-truncate" title={first.title}>{first.title}</span>
      {queued > 0 && mode === "full" ? <span className="shell-strip-queued">{t("shell.strip.queued", { count: queued })}</span> : null}
      <span className="shell-strip-time sv-tabular" title={formatDateTime(first.expiresAt)}>{remainingLabel(first.expiresAt, now, t)}</span>
      <Button variant="ghost" size="sm" busy={busy} onPress={review} className="shell-strip-review">{t("shell.strip.review")}</Button>
    </section>
  );
}
