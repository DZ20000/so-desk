import { useTaskExecutionT } from "./execution-messages.js";
import type { ReactElement, ReactNode } from "react";
import { copyText } from "../../platform/clipboard.js";
import { formatDateTime, formatDuration, formatRelative, useNow } from "../../i18n/index.js";
import { notify } from "../../state/notify.js";
import { intents } from "../../state/router.js";
import { Button, StatusGlyph, type StatusKind } from "../../ui/index.js";
import { useTasksT } from "./messages.js";
import type { StatusLineModel } from "./status-line.js";
import { useConversationNavigationT } from "./conversation-navigation-messages.js";

type T = ReturnType<typeof useTasksT>;

/** The presence segment: who is there and when they were last seen. Never “typing” or “thinking”. */
function presenceText(model: StatusLineModel, now: number, t: T): string | null {
  if (!model.hasAgent) return t("tasks.status.unassigned");
  if (model.presence === "online") {
    const parts = [t("tasks.status.online")];
    // Business updates have already happened; the shared clock can lag a newly received event.
    const activityNow = model.seen?.kind === "activity" ? Math.max(now, Date.parse(model.seen.at)) : now;
    if (model.seen !== null) parts.push(model.seen.kind === "activity" ? t("tasks.status.activeAgo", { ago: formatRelative(model.seen.at, activityNow) }) : t("tasks.status.heartbeatAt", { time: formatDateTime(model.seen.at, "time") }));
    return parts.join(" · ");
  }
  const heartbeat = model.heartbeatAt === null ? null : t("tasks.status.heartbeatAt", { time: formatDateTime(model.heartbeatAt, "time") });
  if (model.presence === "stale") return [t("tasks.status.stale"), heartbeat].filter(Boolean).join(" · ");
  if (model.presence === "offline") return [t("tasks.status.offline"), heartbeat, t("tasks.status.keptSaved")].filter(Boolean).join(" · ");
  return t("tasks.status.unconfirmed");
}

/**
 * Only the current step's words. The step count lives once, on the step-list trigger, so a
 * separately self-reported progress number can never disagree with it here.
 */
function stepText(model: StatusLineModel, t: T, showStep: boolean): string | null {
  return showStep && model.step !== null ? t("tasks.status.now", { label: model.step }) : null;
}

const GLYPH: Readonly<Record<StatusLineModel["kind"], StatusKind>> = {
  "runtime-down": "error", "not-acknowledged": "warning", pending: "neutral", "waiting-user": "attention", blocked: "blocked",
  failed: "failed", completed: "history", cancelled: "history", live: "live", stale: "unfinished", offline: "unfinished",
  unassigned: "unfinished", unconfirmed: "unfinished", resumable: "unfinished", paused: "unfinished", "work-unconfirmed": "unfinished",
};

export interface StatusLineProps {
  readonly model: StatusLineModel | null;
  readonly onShowPending: () => void;
  readonly pendingBusy?: boolean;
  /** False when the same step text is already shown above the conversation. */
  readonly showStep?: boolean;
}

/** One 28px line above the composer; only the state segment is announced, never the clock. */
export function StatusLine({ model, onShowPending, pendingBusy = false, showStep = true }: StatusLineProps): ReactElement {
  const t = useTasksT();
  const te = useTaskExecutionT();
  const tn = useConversationNavigationT();
  const now = useNow(5000);
  let state: ReactNode = null;
  let detail: string | null = null;
  let action: ReactNode = null;
  if (model !== null) {
    const presence = presenceText(model, now, t);
    switch (model.kind) {
      case "runtime-down":
        state = t("tasks.status.runtimeDown");
        action = <Button size="sm" variant="ghost" onPress={() => intents.openConnection("host")}>{t("tasks.status.openConnection")}</Button>;
        break;
      case "not-acknowledged": {
        const waited = model.oldestPending === null ? 0 : now - Date.parse(model.oldestPending.createdAt);
        state = <button type="button" className="tasks-status-link" data-testid="show-pending-message" disabled={pendingBusy} aria-busy={pendingBusy}
          onClick={onShowPending} title={t("tasks.status.showPending")}>{pendingBusy ? tn("tasks.navigation.finding") : t("tasks.status.notAcknowledged", { duration: formatDuration(waited) })}</button>;
        detail = presence;
        const content = model.oldestPending?.content;
        if (content !== undefined) {
          action = <Button size="sm" variant="ghost" icon="copy" onPress={() => { void copyText(content).then((ok) => notify(ok ? { tone: "success", message: t("tasks.list.copied") } : { tone: "error", message: t("tasks.list.copyFailed") })); }}>{t("tasks.status.copyMessage")}</Button>;
        }
        break;
      }
      case "pending":
        state = <button type="button" className="tasks-status-link" data-testid="show-pending-message" disabled={pendingBusy} aria-busy={pendingBusy}
          onClick={onShowPending} title={t("tasks.status.showPending")}>{pendingBusy ? tn("tasks.navigation.finding") : t("tasks.status.pending", { count: model.pendingCount })}</button>;
        detail = presence;
        break;
      case "waiting-user": state = t("tasks.status.waitingUser"); detail = presence; break;
      case "blocked": state = t("tasks.state.blocked"); detail = t("tasks.status.blockedDetail"); break;
      case "failed": state = t("tasks.state.failed"); detail = t("tasks.status.failedDetail"); break;
      case "completed":
        state = model.completedAt === null ? t("tasks.state.succeeded") : t("tasks.status.completedAt", { time: formatDateTime(model.completedAt, "time") });
        detail = t("tasks.status.followUp");
        break;
      case "cancelled": state = t("tasks.state.cancelled"); detail = t("tasks.status.followUp"); break;
      case "live":
        state = te("tasks.execution.running");
        detail = [presence, stepText(model, t, showStep)].filter(Boolean).join(" · ");
        break;
      case "resumable": state = te("tasks.execution.resumable"); detail = presence; break;
      case "paused": state = te("tasks.execution.paused"); detail = te("tasks.execution.retained"); break;
      case "work-unconfirmed": state = te("tasks.execution.unconfirmed"); detail = te("tasks.execution.retained"); break;
      default:
        state = presence;
        detail = stepText(model, t, showStep);
    }
  }
  const title = [typeof state === "string" ? state : model?.kind === "pending" ? t("tasks.status.pending", { count: model.pendingCount }) : null, detail].filter(Boolean).join(" · ");
  return (
    <div className="tasks-statusline" data-tone={model?.tone ?? "neutral"} data-kind={model?.kind ?? "loading"} data-testid="task-status-line">
      <div className="tasks-statusline-text" title={title}>
        {model === null ? null : <StatusGlyph kind={GLYPH[model.kind]} className="tasks-statusline-glyph" />}
        <span className="tasks-statusline-state" role="status" aria-live="polite">{state}</span>
        {detail === null || detail === "" ? null : <span className="tasks-statusline-detail">{detail}</span>}
      </div>
      {action === null ? null : <span className="tasks-statusline-action">{action}</span>}
    </div>
  );
}
