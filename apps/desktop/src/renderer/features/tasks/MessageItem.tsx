import { memo, type ReactElement } from "react";
import type { DesktopTaskMessage } from "../../../shared.js";
import { formatDateTime } from "../../i18n/index.js";
import { Icon, cx } from "../../ui/index.js";
import { MessageAttachments } from "./Attachments.js";
import { TaskReply } from "./TaskReply.js";
import { taskMessageDelivery } from "./domain/index.js";
import { useTasksT } from "./messages.js";

export interface MessageItemProps {
  readonly message: DesktopTaskMessage;
  readonly conversationTaskId?: string;
  /** Same author within two minutes: the visible header is merged, the author stays readable. */
  readonly continued: boolean;
  /** The newest operator message carries the polite receipt announcement. */
  readonly announceReceipt: boolean;
  readonly hasAgent: boolean;
  readonly candidate: boolean;
  /** Agent names known in this conversation, so handoff notes name people instead of ids. */
  readonly agentNames?: ReadonlyMap<string, string> | undefined;
}

function hooks(message: DesktopTaskMessage) {
  return {
    "data-testid": "task-message",
    "data-task-id": message.taskId,
    "data-message-id": message.id,
    "data-sequence": message.sequence,
    "data-role": message.role,
    ...(message.agentId === null ? {} : { "data-agent-id": message.agentId }),
  };
}

const STATUSES = new Set(["queued", "planning", "running", "waiting-user", "blocked", "succeeded", "failed", "cancelled"] as const);
type KnownStatus = typeof STATUSES extends Set<infer S> ? S : never;
const known = (value: string | undefined): value is KnownStatus => value !== undefined && STATUSES.has(value as KnownStatus);

/**
 * The runtime records status and handoff notes in fixed English with agent ids. Only those exact
 * forms are shown in the reader's language with agent names; the recorded text stays available as
 * the hover title. Anything else is literal.
 */
function useSystemText(content: string, agentNames: ReadonlyMap<string, string> | undefined): string | null {
  const t = useTasksT();
  const name = (id: string): string => agentNames?.get(id) ?? id;
  const created = /^Task created with status ([a-z-]+)\.$/u.exec(content);
  if (created !== null && known(created[1])) return t("tasks.system.created", { status: t(`tasks.state.${created[1]}`) });
  const changed = /^Status changed from ([a-z-]+) to ([a-z-]+)\.$/u.exec(content);
  if (changed !== null && known(changed[1]) && known(changed[2])) {
    return t("tasks.system.changed", { from: t(`tasks.state.${changed[1]}`), to: t(`tasks.state.${changed[2]}`) });
  }
  const unassigned = /^Task Agent (.+) was explicitly unassigned\.$/u.exec(content);
  if (unassigned !== null) return t("tasks.system.unassigned", { name: name(unassigned[1]!) });
  const handed = /^Task ownership explicitly changed from (.+?) to (.+)\.$/u.exec(content);
  if (handed !== null) {
    return handed[1] === "unassigned"
      ? t("tasks.system.claimed", { name: name(handed[2]!) })
      : t("tasks.system.handedOver", { from: name(handed[1]!), to: name(handed[2]!) });
  }
  return null;
}

/** Receipts state only what the record proves: saved, or acknowledged at the server time. */
function Receipt({ message, announce, hasAgent }: { readonly message: DesktopTaskMessage; readonly announce: boolean; readonly hasAgent: boolean }): ReactElement {
  const t = useTasksT();
  const acknowledged = taskMessageDelivery(message) === "acknowledged";
  return (
    <p
      className="tasks-receipt"
      data-testid="message-receipt"
      data-receipt={acknowledged ? "acknowledged" : "saved"}
      {...(message.acknowledgedAt === null ? {} : { "data-acknowledged-at": message.acknowledgedAt })}
      {...(announce ? { role: "status" } : {})}
      title={acknowledged ? formatDateTime(message.acknowledgedAt!) : t("tasks.receipt.savedHint")}
    >
      {acknowledged ? (
        <><Icon name="check" className="tasks-receipt-check" />{t("tasks.receipt.acknowledged", { time: formatDateTime(message.acknowledgedAt!, "time") })}</>
      ) : hasAgent ? t("tasks.receipt.saved") : t("tasks.receipt.savedNoAgent")}
    </p>
  );
}

export const MessageItem = memo(function MessageItem({ message, conversationTaskId = message.taskId, continued, announceReceipt, hasAgent, candidate, agentNames }: MessageItemProps): ReactElement {
  const t = useTasksT();
  const systemText = useSystemText(message.role === "system" ? message.content : "", agentNames);
  const time = <time className="tasks-message-time" dateTime={message.createdAt} title={formatDateTime(message.createdAt)}>{formatDateTime(message.createdAt, "time")}</time>;
  if (message.role === "user") {
    const pending = message.acknowledgedAt === null;
    return (
      <article {...hooks(message)} className="tasks-message" data-kind="user" data-candidate={candidate || undefined}>
        <span className="sv-visually-hidden" data-testid="message-author">{t("tasks.list.you")}</span>
        <div className={cx("tasks-bubble", pending && "is-pending")} data-testid="message-body" title={formatDateTime(message.createdAt)}>
          {message.content.length === 0 ? null : <span>{message.content}</span>}
          <MessageAttachments references={message.attachments ?? []} conversationTaskId={conversationTaskId} />
        </div>
        <Receipt message={message} announce={announceReceipt} hasAgent={hasAgent} />
      </article>
    );
  }
  if (message.role === "system") {
    return (
      <article {...hooks(message)} className="tasks-message" data-kind="system">
        <span className="sv-visually-hidden" data-testid="message-author">{t("tasks.list.system")}</span>
        <p className="tasks-system" data-testid="message-body" title={systemText === null ? undefined : message.content}>{systemText ?? message.content}</p>
      </article>
    );
  }
  const author = message.agentName ?? message.agentId ?? t("tasks.list.agent");
  return (
    <article {...hooks(message)} className="tasks-message" data-kind="agent" data-continued={continued || undefined}>
      <header className={cx("tasks-message-head", continued && "sv-visually-hidden")}>
        <span className="tasks-message-author" data-testid="message-author">{author}</span>
        <span aria-hidden="true">·</span>
        {time}
      </header>
      <div className="tasks-md" data-testid="message-body"><TaskReply message={message} conversationTaskId={conversationTaskId} /></div>
      <MessageAttachments references={message.attachments ?? []} conversationTaskId={conversationTaskId} />
    </article>
  );
});
