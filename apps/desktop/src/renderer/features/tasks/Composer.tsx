import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactElement } from "react";
import type { DesktopTaskDetail } from "../../../shared.js";
import { desktopApi } from "../../platform/bridge.js";
import { isTaskMessageSubmitShortcut, taskMessageCanSubmit, TASK_MESSAGE_MAX_LENGTH } from "../../task-message-composer.js";
import { Button, cx } from "../../ui/index.js";
import { taskMessages, type TaskMessageSnapshot } from "./domain/index.js";
import { openTaskBatchDialog } from "./batch-send-ui.js";
import { useBatchSendT } from "./batch-send-messages.js";
import { useConversationLayoutT } from "./conversation-layout-messages.js";
import { useTasksT } from "./messages.js";
import { AttachmentComposer, isFileReferencePaste, useAttachmentSupport } from "./Attachments.js";
import { useAttachmentsT } from "./attachment-messages.js";
import { UncertainFeedback } from "./UncertainFeedback.js";
import { afterTaskWrite } from "./write-effects.js";

const THRESHOLDS = [7200, 7900, 8000] as const;
const carets = new Map<string, { readonly start: number; readonly end: number }>();

export function useTaskMessageSnapshot(taskId: string): TaskMessageSnapshot {
  const subscribe = useCallback((listener: () => void) => taskMessages.subscribe(taskId, listener), [taskId]);
  return useSyncExternalStore(subscribe, () => taskMessages.get(taskId));
}

/** Composer state exposed for acceptance: idle | submitting | uncertain | failed. */
export function composerState(snapshot: TaskMessageSnapshot): "idle" | "submitting" | "uncertain" | "failed" {
  switch (snapshot.send.phase) {
    case "sending": return "submitting";
    case "uncertain": return "uncertain";
    case "rejected": return "failed";
    default: return "idle";
  }
}

export interface ComposerProps {
  readonly taskId: string;
  readonly detail: DesktopTaskDetail | null;
  readonly placeholder: string;
  readonly attention: boolean;
  readonly onSaved: (taskId: string) => void;
  readonly onEscape: () => void;
  readonly onShowMessage: (messageId: string) => void;
  readonly textAreaRef: React.RefObject<HTMLTextAreaElement | null>;
}

export function Composer(props: ComposerProps): ReactElement {
  const t = useTasksT();
  const ta = useAttachmentsT();
  const tb = useBatchSendT();
  const tl = useConversationLayoutT();
  const { taskId } = props;
  const snapshot = useTaskMessageSnapshot(taskId);
  const attachmentSupport = useAttachmentSupport(taskId);
  const { draft, send } = snapshot;
  const state = composerState(snapshot);
  const detailRef = useRef(props.detail);
  detailRef.current = props.detail;
  const [announced, setAnnounced] = useState<number | null>(null);

  // Caret and selection are kept per task across routes and remounts.
  useLayoutEffect(() => {
    const input = props.textAreaRef.current;
    const caret = carets.get(taskId);
    if (input !== null && caret !== undefined && document.activeElement !== input) input.setSelectionRange(caret.start, caret.end);
  }, [props.textAreaRef, taskId]);
  const rememberCaret = () => {
    const input = props.textAreaRef.current;
    if (input !== null) carets.set(taskId, { start: input.selectionStart, end: input.selectionEnd });
  };

  const sending = send.phase === "sending";
  const blocked = sending || send.phase === "uncertain" || snapshot.preparingAttachments ||
    (draft.attachments.length > 0 && attachmentSupport !== "supported");
  const canSend = !blocked && props.detail !== null && taskMessageCanSubmit(draft.text, draft.attachments.length);

  const submit = () => {
    const capturedTaskId = taskId;
    const baseline = detailRef.current;
    const current = taskMessages.get(capturedTaskId);
    if (baseline === null || !taskMessageCanSubmit(current.draft.text, current.draft.attachments.length)) return;
    void taskMessages.send(capturedTaskId, baseline, desktopApi()).then((result) => {
      afterTaskWrite(result);
      if (result.kind === "saved") props.onSaved(capturedTaskId);
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const native = event.nativeEvent;
    if (event.key === "Escape" && !native.isComposing) { event.preventDefault(); props.onEscape(); return; }
    if (!isTaskMessageSubmitShortcut({ key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey, isComposing: native.isComposing, keyCode: native.keyCode })) return;
    event.preventDefault();
    if (canSend) submit();
  };

  const onChange = (value: string) => {
    taskMessages.edit(taskId, value);
    const crossed = [...THRESHOLDS].reverse().find((threshold) => value.length >= threshold) ?? null;
    if (crossed !== announced) setAnnounced(crossed);
  };

  const length = draft.text.length;
  const rejected = send.phase === "rejected" ? send.reason : null;
  return (
    <div
      className={cx("tasks-composer", props.attention && "is-attention")}
      data-testid="message-composer"
      data-task-id={taskId}
      data-send-state={state}
      aria-busy={sending || snapshot.preparingAttachments || undefined}
    >
      {send.phase === "uncertain" ? send.attempt.batchId !== null ? <div className="tasks-uncertain" role="status">
        <span className="tasks-uncertain-text">{tb("composerUncertain")}</span>
        <Button size="sm" onPress={() => openTaskBatchDialog()}>{tb("resume")}</Button>
      </div> : <UncertainFeedback taskId={taskId} send={send} onShowMessage={props.onShowMessage} /> : null}
      {rejected === null || rejected.startsWith("attachments-") ? null : (
        <p className="tasks-composer-error" role="alert">
          {rejected === "too-long" ? t("tasks.composer.tooLong", { max: TASK_MESSAGE_MAX_LENGTH }) : rejected === "empty" ? t("tasks.composer.empty") : t("tasks.composer.notReady")}
        </p>
      )}
      <div className="tasks-composer-box" onMouseDown={(event) => {
        if (event.target === event.currentTarget) { event.preventDefault(); props.textAreaRef.current?.focus(); }
      }}>
        <label className="sv-visually-hidden" htmlFor={`composer-${taskId}`}>{props.detail?.task.agent.id == null ? tl("tasks.composer.noRecipient")
          : tl("tasks.composer.recipient", { name: props.detail.task.agent.name?.trim() || props.detail.task.agent.id })}</label>
        <textarea
          id={`composer-${taskId}`}
          ref={props.textAreaRef}
          className="tasks-composer-input"
          data-testid="message-input"
          rows={1}
          maxLength={TASK_MESSAGE_MAX_LENGTH}
          value={draft.text}
          placeholder={draft.attachments.length > 0 ? ta("attachments.optionalNote") : props.placeholder}
          spellCheck
          onChange={(event) => onChange(event.currentTarget.value)}
          onKeyDown={onKeyDown}
          onPaste={(event) => {
            if (!isFileReferencePaste(event.clipboardData)) return;
            event.preventDefault();
            void taskMessages.prepareAttachments(taskId, "paste", desktopApi());
          }}
          onSelect={rememberCaret}
          onKeyUp={rememberCaret}
          onBlur={rememberCaret}
        />
        <AttachmentComposer snapshot={snapshot} support={attachmentSupport} action={<>
          {length > 7200 ? <span className="tasks-composer-count sv-tabular" aria-hidden="true">{length} / {TASK_MESSAGE_MAX_LENGTH}</span>
            : <span className="tasks-composer-hint" aria-hidden="true">{t("tasks.composer.hint")}</span>}
          <Button variant="primary" className="tasks-send" size="sm" aria-label={sending ? t("tasks.composer.saving") : t("tasks.composer.sendTip")}
            data-testid="message-send" busy={sending} isDisabled={!canSend} onPress={submit}>{t("tasks.composer.send")}</Button>
        </>} />
      </div>
      <span className="sv-visually-hidden" role="status">
        {announced === null ? "" : t("tasks.composer.count", { count: announced, max: TASK_MESSAGE_MAX_LENGTH })}
        {send.phase === "saved" ? t("tasks.composer.saved") : ""}
      </span>
    </div>
  );
}
