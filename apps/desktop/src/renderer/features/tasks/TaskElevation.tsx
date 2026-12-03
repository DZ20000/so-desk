import { useEffect, useRef, useState, type ReactElement } from "react";
import type { DesktopTaskDetail, ElevationRequestView } from "@sovereign/control-plane-contract";
import { formatDateTime } from "../../i18n/index.js";
import { desktopApi } from "../../platform/bridge.js";
import { useActionLock } from "../../state/feature-state.js";
import { queryClient } from "../../state/query.js";
import { readRuntimeEpoch } from "../../state/runtime-state.js";
import { Button } from "../../ui/index.js";
import { useElevationT } from "./elevation-messages.js";
import { taskDetailQueryKey } from "./queries.js";
import "./elevation.css";

const terminal = new Set<ElevationRequestView["phase"]>(["succeeded", "failed", "denied", "cancelled", "expired", "outcome-unknown"]);
const authorizationActive = (request: ElevationRequestView) => request.taskAuthorizationActive === true || !terminal.has(request.phase);

function ElevationRequest({ request }: { readonly request: ElevationRequestView }): ReactElement {
  const t = useElevationT(), lock = useActionLock(`tasks:elevation:${request.taskId}:${request.id}`);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const signature = JSON.stringify([request.phase, request.currentStep, request.taskAuthorizationActive, request.completedStepCount, request.error]);
  const [feedback, setFeedback] = useState<{ readonly signature: string; readonly kind: "revokingNotice" | "stoppingNotice" | "uncertain" } | null>(null);
  const active = authorizationActive(request), trusted = request.taskAuthorizationActive === true;
  const cancel = desktopApi().cancelElevation;
  const revoke = (hard: boolean) => {
    if (!cancel) return;
    void lock.run(async () => {
      const epoch = readRuntimeEpoch(), key = taskDetailQueryKey(request.taskId, epoch);
      setFeedback({ signature, kind: hard ? "stoppingNotice" : "revokingNotice" });
      try {
        const result = await cancel(request.id, hard, request.taskId);
        if (epoch !== readRuntimeEpoch() || result.id !== request.id || result.taskId !== request.taskId)
          throw new Error("Administrator revocation context changed.");
        await queryClient.cancelQueries({ queryKey: key, exact: true });
        if (epoch !== readRuntimeEpoch()) throw new Error("Runtime changed after administrator revocation.");
        queryClient.setQueryData<DesktopTaskDetail>(key, current => current?.task.id === request.taskId
          ? { ...current, elevationRequests: current.elevationRequests?.map(value => value.id === result.id ? result : value) ?? [] }
          : current);
        if (mounted.current) setFeedback(null);
        void queryClient.invalidateQueries({ queryKey: key, exact: true });
      } catch {
        if (mounted.current) setFeedback({ signature, kind: "uncertain" });
      }
    });
  };
  const label = trusted
    ? t(request.phase === "succeeded" ? "tasks.elevation.trustedDone" : request.phase === "failed" ? "tasks.elevation.trustedFailed" : "tasks.elevation.trusted")
    : t(`tasks.elevation.${request.phase}`);
  const explanation = request.error ?? t(trusted ? "tasks.elevation.detail.trusted" : request.phase === "pending"
    ? "tasks.elevation.detail.pending" : request.phase === "awaiting-uac" ? "tasks.elevation.detail.uac"
      : request.phase === "running" ? "tasks.elevation.detail.running" : "tasks.elevation.detail.ended");
  return (
    <article className="task-elevation-request" data-request-id={request.id} data-phase={request.phase}>
      <div className="task-elevation-heading"><strong>{label}</strong><span>{request.approvedStepCount
        ? t("tasks.elevation.progress", { completed: request.completedStepCount, approved: request.approvedStepCount })
        : t("tasks.elevation.fixedSteps", { count: request.stepCount })}</span></div>
      <p className="task-elevation-reason">{request.reason}</p>
      <p>{explanation}</p>
      {active && request.grantExpiresAt ? <small>{t("tasks.elevation.expiry", { time: formatDateTime(request.grantExpiresAt) })}</small> : null}
      {active ? cancel ? <div className="task-elevation-actions">
        <Button size="sm" variant="ghost" isDisabled={lock.locked} onPress={() => revoke(false)}>
          {t(trusted ? "tasks.elevation.revokeTask" : "tasks.elevation.revokeNext")}</Button>
        {request.currentStep ? <Button size="sm" variant="secondary" isDisabled={lock.locked} onPress={() => revoke(true)}>{t("tasks.elevation.stop")}</Button> : null}
      </div> : <small>{t("tasks.elevation.unavailable")}</small> : null}
      {feedback?.signature === signature ? <p role="status">{t(`tasks.elevation.${feedback.kind}`)}</p> : null}
    </article>
  );
}

/** Approval stays in the native helper; this view only displays evidence and reduces authority. */
export function TaskElevationRequests({ taskId, requests }: {
  readonly taskId: string; readonly requests: readonly ElevationRequestView[] | undefined;
}): ReactElement | null {
  const t = useElevationT(), visible = requests?.filter(request => request.taskId === taskId).slice(-2) ?? [];
  if (!visible.length) return null;
  const heading = `task-elevation-${taskId}`;
  return <section className="tasks-column task-elevation-pane" aria-labelledby={heading} data-testid="task-elevation">
    <h3 id={heading} className="sv-group-title">{t("tasks.elevation.title")}</h3>
    <div className="task-elevation-list">{visible.map(request => <ElevationRequest key={request.id} request={request} />)}</div>
  </section>;
}
