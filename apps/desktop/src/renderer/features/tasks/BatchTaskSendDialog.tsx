import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { desktopApi } from "../../platform/bridge.js";
import { TASK_MESSAGE_MAX_LENGTH } from "../../task-message-composer.js";
import { Button, Checkbox, Dialog, InfoBar } from "../../ui/index.js";
import { useTaskBatchSnapshot } from "./BatchTaskSend.js";
import { useBatchSendT } from "./batch-send-messages.js";
import { setTaskBatchDialogOpen, useTaskBatchDialog } from "./batch-send-ui.js";
import { taskMessageBatches } from "./domain/index.js";
import { readFreshTaskDetail, type TaskEntry } from "./queries.js";
import { afterTaskWrite } from "./write-effects.js";
import "./batch-send.css";

/** One shell-owned dialog: closing or navigating never discards an in-flight or uncertain result. */
export function BatchTaskSendDialog({ entries }: { readonly entries: readonly TaskEntry[] }): ReactElement {
  const t = useBatchSendT();
  const view = useTaskBatchDialog();
  const { draft, batch } = useTaskBatchSnapshot();
  const actionLock = useRef(false);
  const actionButtonRef = useRef<HTMLButtonElement>(null);
  const restoreActionFocus = useRef(false);
  const [working, setWorking] = useState(false);
  const [feedback, setFeedback] = useState<"readFailed" | "invalid" | "actionFailed" | "reviewFailed" | null>(null);
  const selected = new Set(draft.taskIds);
  const candidates = entries.filter(entry => view.candidateIds === null || view.candidateIds.includes(entry.task.id) || selected.has(entry.task.id));
  const unavailable = draft.taskIds.filter(id => !entries.some(entry => entry.task.id === id));
  const locked = working || batch?.busy === true;
  useLayoutEffect(() => {
    if (!view.open) { restoreActionFocus.current = false; return; }
    if (working || !restoreActionFocus.current) return;
    restoreActionFocus.current = false;
    const button = actionButtonRef.current;
    if (button === null) return;
    const document = button.ownerDocument, active = document.activeElement;
    const dialog = button.closest<HTMLElement>('[role="dialog"]');
    // Disabling or removing an async action can leave WebView2 focus on BODY.
    // Retain a real focus choice; only recover focus that the action lost.
    if (active === null || active === document.body || !active.isConnected ||
        (dialog?.contains(active) === true && active.matches(":disabled"))) {
      (button.disabled ? dialog : button)?.focus({ preventScroll: true });
    }
  }, [view.open, working]);
  const perform = (action: () => Promise<void>, failure: "readFailed" | "actionFailed" | "reviewFailed") => {
    if (actionLock.current || taskMessageBatches.get().batch?.busy) return;
    actionLock.current = true;
    const button = actionButtonRef.current;
    restoreActionFocus.current = button?.closest('[role="dialog"]')?.contains(button.ownerDocument.activeElement) === true;
    setWorking(true); setFeedback(null);
    void action().catch(() => setFeedback(failure)).finally(() => { actionLock.current = false; setWorking(false); });
  };
  const send = () => perform(async () => {
    const current = taskMessageBatches.get();
    if (current.batch !== null) {
      if (!current.batch.started) await taskMessageBatches.start(current.batch.id, desktopApi(), afterTaskWrite);
      return;
    }
    const ids = [...current.draft.taskIds];
    const chosen = ids.map(id => entries.find(entry => entry.task.id === id));
    if (ids.length < 1 || ids.length > 5 || chosen.some(entry => entry === undefined) || !current.draft.text.trim()) {
      setFeedback("invalid"); return;
    }
    const targets = await Promise.all(chosen.map(async entry => ({
      taskId: entry!.task.id, title: entry!.task.title, baseline: await readFreshTaskDetail(entry!.task.id),
    })));
    const created = taskMessageBatches.create({ text: current.draft.text, targets });
    if (created.kind !== "created") { setFeedback("invalid"); return; }
    await taskMessageBatches.start(created.batchId, desktopApi(), afterTaskWrite);
  }, "readFailed");
  const review = (taskId: string) => perform(async () => {
    const current = taskMessageBatches.get().batch;
    if (current === null) return;
    const result = taskMessageBatches.review(current.id, taskId, await readFreshTaskDetail(taskId));
    if (result.kind === "saved") afterTaskWrite(result);
    else if (result.kind !== "reviewed") setFeedback("reviewFailed");
  }, "reviewFailed");
  const retry = (taskIds: readonly string[]) => perform(async () => {
    const batchId = taskMessageBatches.get().batch?.id;
    if (batchId === undefined) return;
    for (const taskId of taskIds) {
      let item = taskMessageBatches.get().batch?.items.find(value => value.taskId === taskId);
      if (item === undefined || !["failed", "blocked", "uncertain"].includes(item.phase)) continue;
      const fresh = await readFreshTaskDetail(taskId);
      if (item.phase === "uncertain") {
        // This button is available only after a separate explicit review. Recheck before the retry.
        if (item.reviewToken === null) continue;
        const result = taskMessageBatches.review(batchId, taskId, fresh);
        if (result.kind === "saved") { afterTaskWrite(result); continue; }
        item = taskMessageBatches.get().batch?.items.find(value => value.taskId === taskId);
        if (item?.reviewToken === null || item?.reviewToken === undefined) continue;
      }
      await taskMessageBatches.retry(batchId, taskId, fresh, desktopApi(),
        item?.reviewToken === null || item?.reviewToken === undefined ? {} : { reviewToken: item.reviewToken }, afterTaskWrite);
    }
  }, "actionFailed");
  const select = (taskId: string, checked: boolean) => {
    const ids = taskMessageBatches.get().draft.taskIds;
    if (checked && ids.length >= 5) return;
    taskMessageBatches.editDraft({ taskIds: checked ? [...ids, taskId] : ids.filter(id => id !== taskId) });
  };
  const saved = batch?.items.filter(item => item.phase === "saved").length ?? 0;
  const failed = batch?.items.filter(item => item.phase === "failed" || item.phase === "blocked") ?? [];
  const uncertain = batch?.items.filter(item => item.phase === "uncertain").length ?? 0;
  const footer = <div className="tasks-batch-footer">
    <span>{batch === null ? t("selected", { count: selected.size }) : t("summary", { saved, failed: failed.length, uncertain })}</span>
    {batch === null ? <>
      <Button variant="ghost" isDisabled={working} onPress={() => setTaskBatchDialogOpen(false)}>{t("cancel")}</Button>
      <Button variant="primary" buttonRef={actionButtonRef} busy={working} isDisabled={selected.size < 1 || selected.size > 5 || unavailable.length > 0 || !draft.text.trim()}
        data-testid="task-batch-send" onPress={send}>{t("send", { count: selected.size })}</Button>
    </> : <>
      <Button variant="ghost" isDisabled={locked || uncertain > 0} onPress={() => {
        if (taskMessageBatches.clear(batch.id)) setFeedback(null);
      }}>{t("newMessage")}</Button>
      <Button buttonRef={actionButtonRef} onPress={() => setTaskBatchDialogOpen(false)}>{t("done")}</Button>
    </>}
  </div>;
  return <Dialog className="tasks-batch-dialog" title={t(batch === null ? "title" : "results")} isOpen={view.open}
    onOpenChange={setTaskBatchDialogOpen} isDismissable={!working} footer={footer} data-testid="task-batch-dialog">
    {feedback === null ? null : <InfoBar tone="error">{t(feedback)}</InfoBar>}
    {batch === null ? <>
      <p className="tasks-batch-intro">{t("choose")}</p>
      {candidates.length === 0 && unavailable.length === 0 ? <p className="tasks-batch-note">{t("noTasks")}</p> : null}
      <ul className="tasks-batch-list">
        {candidates.map(entry => <li key={entry.task.id} className="tasks-batch-item" data-task-id={entry.task.id}>
          <Checkbox label={entry.task.title} isSelected={selected.has(entry.task.id)}
            isDisabled={working || (!selected.has(entry.task.id) && selected.size >= 5)}
            onChange={checked => select(entry.task.id, checked)} />
          <span className="tasks-batch-item-meta">{entry.task.agent.name?.trim() || entry.task.agent.id || t("unassigned")}</span>
        </li>)}
        {unavailable.map(id => <li key={id} className="tasks-batch-item">
          <Checkbox label={t("unavailable")} isSelected onChange={() => select(id, false)} isDisabled={working} />
        </li>)}
      </ul>
      <label className="tasks-batch-content">{t("content")}
        <textarea className="tasks-batch-input" data-testid="task-batch-input" value={draft.text} disabled={working}
          maxLength={TASK_MESSAGE_MAX_LENGTH} onChange={event => taskMessageBatches.editDraft({ text: event.currentTarget.value })} />
      </label>
      <p className="tasks-batch-note">{t("textOnly")}</p>
    </> : <>
      <ul className="tasks-batch-list" aria-live="polite">
        {batch.items.map(item => <li key={item.taskId} className="tasks-batch-item" data-task-id={item.taskId} data-result={item.phase}>
          <div className="tasks-batch-item-text">
            <span className="tasks-batch-item-title">{item.title}</span>
            <span className="tasks-batch-item-meta">{t(item.phase)}</span>
            {item.phase === "uncertain" && item.reviewToken !== null ? <span className="tasks-batch-item-meta">{t("reviewedUncertain")}</span> : null}
          </div>
          {item.phase === "uncertain" ? <Button size="sm" isDisabled={locked} onPress={() => review(item.taskId)}>{t("review")}</Button> : null}
          {item.phase === "uncertain" && item.reviewToken !== null ? <Button size="sm" isDisabled={locked} onPress={() => retry([item.taskId])}>{t("retryUncertain")}</Button> : null}
          {item.phase === "failed" || item.phase === "blocked" ? <Button size="sm" isDisabled={locked} onPress={() => retry([item.taskId])}>{t("retry")}</Button> : null}
        </li>)}
      </ul>
      <p className="tasks-batch-note">{t("resultHint")}</p>
      <div className="tasks-batch-result-actions">
        {!batch.started ? <Button busy={locked} onPress={send}>{t("send", { count: batch.items.length })}</Button> : null}
        {failed.length > 1 ? <Button isDisabled={locked} onPress={() => retry(failed.map(item => item.taskId))}>{t("retryFailed", { count: failed.length })}</Button> : null}
      </div>
      <details className="tasks-batch-sent-text"><summary>{t("content")}</summary><p>{batch.content}</p></details>
    </>}
  </Dialog>;
}
