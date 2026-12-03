import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { useStickToBottom } from "use-stick-to-bottom";
import { compareTaskHistoryMessages, type DesktopTaskContextSummary, type DesktopTaskMessage } from "@sovereign/control-plane-contract";
import { formatDateTime, useNow } from "../../i18n/index.js";
import { useDocumentVisible } from "../../state/store.js";
import { Button, EmptyState, Icon, ScrollRegion, Skeleton } from "../../ui/index.js";
import { MessageItem } from "./MessageItem.js";
import { ContextSummary } from "./ContextSummary.js";
import { conversationEntries, summaryCovers } from "./context-summary-history.js";
import { useTasksT } from "./messages.js";
import { markTaskSeen, readTaskSeen } from "./unread.js";

const GROUP_MS = 120_000;

export interface MessageListHandle {
  scrollToBottom(): void;
  scrollToMessage(messageId: string): boolean;
  focus(): void;
}

export interface MessageListProps {
  readonly taskId: string;
  readonly historySourceTaskIds?: readonly string[] | undefined;
  readonly messages: readonly DesktopTaskMessage[];
  readonly contextSummaries?: readonly DesktopTaskContextSummary[] | undefined;
  readonly messageCount: number;
  readonly loading: boolean;
  readonly active: boolean;
  readonly hasAgent: boolean;
  readonly candidateIds: ReadonlySet<string>;
  readonly canLoadOlder: boolean;
  readonly loadingOlder: boolean;
  readonly olderError: string | null;
  readonly onLoadOlder: () => void;
  /** The task's current owner, whose name may not appear on any message yet. */
  readonly owner?: { readonly id: string | null; readonly name: string | null } | undefined;
}

function dayKey(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}` : "";
}

/** Where the “New messages” divider goes: after the last position the operator saw. */
function firstNewIndex(taskId: string, messages: readonly DesktopTaskMessage[], messageCount: number): number {
  const seen = readTaskSeen(taskId);
  if (seen === undefined) return -1;
  const start = seen.sequence !== null
    ? messages.findIndex((message) => message.taskId === taskId && message.sequence > seen.sequence!)
    : messageCount > seen.count ? Math.max(0, messages.length - (messageCount - seen.count)) : -1;
  if (start < 0) return -1;
  const agent = messages.findIndex((message, index) => index >= start && message.role === "assistant");
  return agent;
}

export const MessageList = forwardRef<MessageListHandle, MessageListProps>(function MessageList(props, ref): ReactElement {
  const t = useTasksT();
  const now = useNow(60_000);
  const visible = useDocumentVisible();
  const { scrollRef, contentRef, isAtBottom, scrollToBottom, stopScroll, state } = useStickToBottom({ initial: "instant", resize: "instant" });
  const resumeAtBottom = useRef<boolean | null>(null);
  // Preserve the reading intent before hidden layout changes the library's lock.
  useLayoutEffect(() => {
    if (!props.active) {
      resumeAtBottom.current = state.isAtBottom;
      return;
    }
    const follow = resumeAtBottom.current;
    resumeAtBottom.current = null;
    if (follow === null) return;
    if (follow) void scrollToBottom("instant");
    else stopScroll();
  }, [props.active, scrollToBottom, state, stopScroll]);
  const regionRef = useRef<HTMLDivElement | null>(null);
  const { messages, taskId } = props;
  const summaries = (props.contextSummaries ?? []).filter(summary => (props.historySourceTaskIds ?? [taskId]).includes(summary.taskId));
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const pendingScroll = useRef<string | null>(null);
  const anchor = useRef<{ readonly element: HTMLElement; readonly top: number } | null>(null);
  const preserveSummary = (summaryId: string) => {
    stopScroll();
    const element = regionRef.current?.querySelector<HTMLElement>(`[data-summary-id="${CSS.escape(summaryId)}"]`);
    if (element) {
      const saved = { element, top: element.getBoundingClientRect().top };
      anchor.current = saved;
      // Archive query updates render the child alone, so also restore after that commit.
      requestAnimationFrame(() => {
        if (anchor.current !== saved || !saved.element.isConnected || !regionRef.current) return;
        regionRef.current.scrollTop += saved.element.getBoundingClientRect().top - saved.top;
        anchor.current = null;
      });
    }
  };
  useLayoutEffect(() => {
    const saved = anchor.current;
    if (saved?.element.isConnected && regionRef.current) regionRef.current.scrollTop += saved.element.getBoundingClientRect().top - saved.top;
    anchor.current = null;
    if (pendingScroll.current === null) return;
    const element = regionRef.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(pendingScroll.current)}"]`);
    if (element) { element.scrollIntoView({ block: "center" }); pendingScroll.current = null; }
  });
  const newest = messages.at(-1);
  const newestOwn = messages.findLast(message => message.taskId === taskId);
  // The divider position is fixed when the conversation opens, not moved by later reads.
  const [divider, setDivider] = useState<{ readonly taskId: string; readonly messageId: string | null } | null>(null);
  useEffect(() => {
    if (divider?.taskId === taskId || messages.length === 0) return;
    const index = firstNewIndex(taskId, messages, props.messageCount);
    setDivider({ taskId, messageId: messages[index]?.id ?? null });
  }, [divider, messages, props.messageCount, taskId]);
  const dividerId = divider?.taskId === taskId ? divider.messageId : null;

  // Messages that arrived while the operator was reading further up.
  const leftBottomAt = useRef<DesktopTaskMessage | null>(null);
  if (isAtBottom) leftBottomAt.current = null;
  else if (leftBottomAt.current === null) leftBottomAt.current = newest ?? null;
  const arrived = leftBottomAt.current === null ? 0 : messages.filter((message) => compareTaskHistoryMessages(message, leftBottomAt.current!) > 0 && message.role !== "user").length;

  useEffect(() => {
    if (!props.active || !visible || !isAtBottom || props.loading) return;
    markTaskSeen(taskId, props.messageCount, newestOwn?.sequence ?? null);
  }, [isAtBottom, newestOwn?.sequence, props.active, props.loading, props.messageCount, taskId, visible]);

  useImperativeHandle(ref, () => ({
    scrollToBottom: () => { void scrollToBottom("instant"); },
    scrollToMessage: (messageId) => {
      const message = regionRef.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`);
      if (message === null || message === undefined) {
        const target = messages.find(item => item.id === messageId);
        const summary = target && summaries.find(item => summaryCovers(item, target));
        if (!summary) return false;
        preserveSummary(summary.id);
        pendingScroll.current = messageId;
        setOpened(current => new Set(current).add(summary.id));
        return true;
      }
      message.scrollIntoView({ block: "center" });
      return true;
    },
    focus: () => regionRef.current?.focus(),
  }), [messages, summaries, scrollToBottom]);

  const lastUserId = useMemo(() => messages.findLast((message) => message.role === "user")?.id, [messages]);
  const ownerId = props.owner?.id ?? null;
  const ownerName = props.owner?.name?.trim() || null;
  const agentNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const message of messages) {
      const name = message.agentName?.trim();
      if (message.agentId !== null && name) names.set(message.agentId, name);
    }
    if (ownerId !== null && ownerName !== null) names.set(ownerId, ownerName);
    return names;
  }, [messages, ownerId, ownerName]);
  const items: ReactElement[] = [];
  let previous: DesktopTaskMessage | undefined;
  let previousDay: string | undefined;
  for (const entry of conversationEntries(messages, summaries)) {
    if (entry.kind === "summary") {
      const summary = entry.summary;
      const day = dayKey(summary.endedAt);
      if (previousDay !== day) items.push(<p key={`day-summary-${summary.id}`} className="tasks-day">{day === dayKey(new Date(now).toISOString()) ? t("tasks.list.today") : formatDateTime(summary.endedAt, "date")}</p>);
      items.push(<ContextSummary key={`summary-${summary.id}`} conversationTaskId={taskId} summary={summary} messages={messages} expanded={opened.has(summary.id)}
        onToggle={() => setOpened(current => { const next = new Set(current); if (next.has(summary.id)) next.delete(summary.id); else next.add(summary.id); return next; })}
        beforeChange={() => preserveSummary(summary.id)} hasAgent={props.hasAgent} candidateIds={props.candidateIds} agentNames={agentNames} />);
      previous = undefined;
      previousDay = day;
      continue;
    }
    const message = entry.message;
    const day = dayKey(message.createdAt);
    if (previousDay !== day) {
      items.push(
        <p key={`day-${message.id}`} className="tasks-day">
          {day === dayKey(new Date(now).toISOString()) ? t("tasks.list.today") : formatDateTime(message.createdAt, "date")}
        </p>,
      );
    }
    if (message.id === dividerId) {
      items.push(<p key="new-divider" className="tasks-new-divider" data-testid="message-new-divider" data-before-message-id={message.id}><span>{t("tasks.list.newMessages")}</span></p>);
    }
    const continued = previous !== undefined && previous.role === "assistant" && message.role === "assistant" &&
      previous.taskId === message.taskId && previous.agentId === message.agentId && dayKey(previous.createdAt) === day &&
      Date.parse(message.createdAt) - Date.parse(previous.createdAt) < GROUP_MS && message.id !== dividerId;
    items.push(
      <MessageItem key={message.id} conversationTaskId={taskId} message={message} continued={continued} announceReceipt={message.id === lastUserId}
        hasAgent={props.hasAgent} candidate={props.candidateIds.has(message.id)} agentNames={agentNames} />,
    );
    previous = message;
    previousDay = day;
  }

  return (
    <div className="tasks-stream-area">
      <ScrollRegion
        region="conversation"
        className="tasks-stream"
        scrollRef={(element) => { regionRef.current = element; scrollRef(element); }}
        tabIndex={0}
        aria-label={t("tasks.list.label")}
      >
        <div ref={contentRef} className="tasks-column tasks-stream-content" data-testid="message-list" data-task-id={taskId} role="log" aria-live="off">
          {props.canLoadOlder || props.olderError !== null ? (
            <div className="tasks-older">
              <Button size="sm" variant="ghost" busy={props.loadingOlder} onPress={props.onLoadOlder}>{t("tasks.list.loadOlder")}</Button>
              {props.olderError === null ? null : <span className="tasks-older-error" role="alert">{t("tasks.list.olderFailed")}</span>}
            </div>
          ) : null}
          {props.loading && messages.length === 0 ? <Skeleton lines={3} /> : null}
          {!props.loading && messages.length === 0 && items.length === 0 ? <EmptyState icon="chat" title={t("tasks.list.empty")} /> : null}
          {items}
        </div>
      </ScrollRegion>
      {!isAtBottom ? (
        <button type="button" className="tasks-jump" onClick={() => { void scrollToBottom("smooth"); }}>
          <Icon name="arrow-up" className="tasks-jump-icon" />
          <span role="status">{arrived > 0 ? t("tasks.list.jumpNew", { count: arrived }) : t("tasks.list.jumpLatest")}</span>
        </button>
      ) : null}
    </div>
  );
});
