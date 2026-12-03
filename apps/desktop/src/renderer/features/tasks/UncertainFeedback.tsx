import { useState, type ReactElement } from "react";
import { desktopApi } from "../../platform/bridge.js";
import { Button, Icon } from "../../ui/index.js";
import { taskMessages, type TaskMessageSendState } from "./domain/index.js";
import { afterTaskWrite } from "./write-effects.js";
import { useAttachmentsT } from "./attachment-messages.js";
import { useTasksT } from "./messages.js";
import { readFreshTaskDetail } from "./queries.js";

type Uncertain = Extract<TaskMessageSendState, { phase: "uncertain" }>;

/**
 * A committed write whose reply was lost. The draft stays editable, ordinary Send stays disabled,
 * nothing is retried. The operator may check history (a read only), and then explicitly send again
 * after seeing that a duplicate is possible. A history match is only a candidate.
 */
export function UncertainFeedback({ taskId, send, onShowMessage }: { readonly taskId: string; readonly send: Uncertain; readonly onShowMessage: (id: string) => void }): ReactElement {
  const t = useTasksT();
  const ta = useAttachmentsT();
  const hasReferences = send.attempt.attachments.length > 0;
  const [checking, setChecking] = useState(false);
  const [resending, setResending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const review = send.review;

  const check = () => {
    if (checking) return;
    const attemptId = send.attempt.id;
    setChecking(true);
    setProblem(null);
    void readFreshTaskDetail(taskId)
      .then((fresh) => {
        const result = taskMessages.review(taskId, attemptId, fresh);
        if (result.kind === "rejected") setProblem(t("tasks.uncertain.reviewFailed", { error: result.error }));
        else if (result.kind === "reviewed" && result.review.candidates[0] !== undefined) onShowMessage(result.review.candidates[0].id);
      })
      .catch((error: unknown) => setProblem(t("tasks.uncertain.reviewFailed", { error: error instanceof Error ? error.message : String(error) })))
      .finally(() => setChecking(false));
  };

  const sendAgain = () => {
    if (review === null || resending) return;
    setResending(true);
    setProblem(null);
    void taskMessages.resend(taskId, { reviewToken: review.token, acceptDuplicateRisk: true }, desktopApi())
      .then((result) => {
        afterTaskWrite(result);
        if (result.kind === "blocked" && result.reason !== "sending") setProblem(t("tasks.uncertain.stale"));
      })
      .finally(() => setResending(false));
  };

  return (
    <div className="tasks-uncertain" data-testid="message-send-feedback" data-state="uncertain" role="status">
      <Icon name="warning" className="tasks-uncertain-icon" />
      <div className="tasks-uncertain-text">
        <strong>{t("tasks.uncertain.title")}</strong>
        <span>{hasReferences ? ta("attachments.uncertain.body") : t("tasks.uncertain.body")}</span>
        {review === null ? null : (
          <span>{hasReferences ? (review.candidates.length === 0 ? ta("attachments.uncertain.none") : ta("attachments.uncertain.candidates", { count: review.candidates.length })) :
            review.candidates.length === 0 ? t("tasks.uncertain.none") : t("tasks.uncertain.candidates", { count: review.candidates.length })}</span>
        )}
        {review === null ? null : <span className="tasks-uncertain-risk">{t("tasks.uncertain.duplicate")}</span>}
        {problem === null ? null : <span className="tasks-uncertain-problem" role="alert">{problem}</span>}
      </div>
      <div className="tasks-uncertain-actions">
        <Button size="sm" variant="secondary" busy={checking} onPress={check} data-testid="message-check-state">{t("tasks.uncertain.check")}</Button>
        {review === null ? null : (
          <Button size="sm" variant="ghost" busy={resending} onPress={sendAgain} data-testid="message-send-again">{t("tasks.uncertain.sendAgain")}</Button>
        )}
      </div>
    </div>
  );
}
