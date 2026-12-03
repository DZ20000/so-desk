import type { ReactElement } from "react";
import { isTaskWindow } from "../../platform/window-context.js";
import { MessageAttachments } from "./Attachments.js";
import { formatDateTime } from "../../i18n/index.js";
import { Button, EmptyState, IconButton, InfoBar, Skeleton } from "../../ui/index.js";
import { useTaskBrowserT } from "./browser-messages.js";
import { useTaskCoordinationHistory } from "./coordination-history.js";
import { useInspectorT } from "./inspector-messages.js";

/**
 * Agent-to-Agent coordination for this task. Every control here only reads: nothing is consumed,
 * acknowledged or sent, and these delivery fields are never used as conversation receipts.
 */
export function CoordinationPanel({ taskId, active }: { readonly taskId: string; readonly active: boolean }): ReactElement {
  const t = useTaskBrowserT();
  const ti = useInspectorT();
  const history = useTaskCoordinationHistory(taskId, { active });
  const inbox = history.inbox;
  const messages = inbox?.messages ?? [];
  const retry = () => { void history.refresh(); };
  return (
    <div className="tasks-coordination" data-testid="task-coordination">
      <p className="tasks-muted">{t("tasks.coordination.note")}</p>
      <div className="tasks-coordination-bar">
        <span className="tasks-muted" role="status">
          {inbox === null ? null : ti("tasks.coordination.counts", { pending: inbox.pendingCount, unread: inbox.unreadCount })}
        </span>
        <IconButton icon="sync" size="sm" label={ti("tasks.coordination.refresh")} busy={history.refreshing} isDisabled={!active}
          onPress={retry} data-testid="task-coordination-refresh" />
      </div>
      {history.error === null ? null : (
        <InfoBar tone="error" action={<Button size="sm" onPress={retry}>{ti("tasks.coordination.retry")}</Button>}>
          {history.stale ? ti("tasks.coordination.stale") : t("tasks.coordination.failed")}
        </InfoBar>
      )}
      {history.loading ? <Skeleton lines={2} /> : null}
      {!history.loading && inbox !== null && messages.length === 0 ? <EmptyState title={t("tasks.coordination.empty")} /> : null}
      {history.canLoadOlder || history.olderError !== null ? (
        <div className="tasks-older">
          <Button size="sm" variant="ghost" busy={history.loadingOlder} isDisabled={!history.canLoadOlder || history.refreshing}
            onPress={() => { void history.loadOlder(); }} data-testid="task-coordination-older">{t("tasks.coordination.older")}</Button>
          {history.olderError === null ? null : <span className="tasks-older-error" role="alert">{ti("tasks.coordination.olderFailed")}</span>}
        </div>
      ) : null}
      {messages.length === 0 ? null : (
        <ul className="tasks-coordination-list">
          {messages.map((message) => (
            <li key={message.id} className="tasks-coordination-item" data-message-id={message.id} data-delivery-state={message.deliveryState}>
              <span className="tasks-row-secondary">
                {ti("tasks.coordination.route", { sender: message.sender.agentName, recipient: message.recipient.intendedAgentName ?? message.recipient.taskTitle })}
                {" · "}{ti(`tasks.coordination.kind.${message.kind}`)}
                {" · "}<time dateTime={message.createdAt} title={formatDateTime(message.createdAt)}>{formatDateTime(message.createdAt, "time")}</time>
              </span>
              <p className="tasks-coordination-content">{message.content}</p>
              <MessageAttachments references={message.attachments ?? []} allowInspection={!isTaskWindow()} />
              <span className="tasks-coordination-state">
                {ti(`tasks.coordination.state.${message.deliveryState}`)}
                {message.requiresAcknowledgement && message.acknowledgedAt === null ? ` · ${ti("tasks.coordination.ackRequired")}` : null}
              </span>
            </li>
          ))}
        </ul>
      )}
      {inbox === null ? null : <p className="tasks-muted">{ti("tasks.coordination.updated", { time: formatDateTime(inbox.generatedAt, "time") })}</p>}
    </div>
  );
}
