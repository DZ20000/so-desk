import { useQuery } from "@tanstack/react-query";
import { useId, type ReactElement } from "react";
import type { DesktopTaskContextSummary, DesktopTaskMessage, DesktopTaskSummaryMessages } from "../../../shared.js";
import { formatDateTime } from "../../i18n/index.js";
import { invokeTool } from "../../platform/bridge.js";
import { useRuntimeEpoch } from "../../state/runtime-state.js";
import { AgentMarkdown } from "./AgentMarkdown.js";
import { MessageItem } from "./MessageItem.js";
import { summaryOriginals } from "./context-summary-history.js";
import { useTasksT } from "./messages.js";
import { readInEpoch } from "./queries.js";

export function ContextSummary({ summary, conversationTaskId = summary.taskId, messages, expanded, onToggle, beforeChange, hasAgent, candidateIds, agentNames }: {
  readonly summary: DesktopTaskContextSummary;
  readonly conversationTaskId?: string;
  readonly messages: readonly DesktopTaskMessage[];
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly beforeChange: () => void;
  readonly hasAgent: boolean;
  readonly candidateIds: ReadonlySet<string>;
  readonly agentNames: ReadonlyMap<string, string>;
}): ReactElement {
  const t = useTasksT();
  const id = useId();
  const epoch = useRuntimeEpoch();
  const hasRange = summary.fromSequence !== null && summary.throughSequence !== null;
  const loaded = summaryOriginals(summary, messages);
  const complete = hasRange && loaded.length === summary.throughSequence! - summary.fromSequence! + 1;
  const query = useQuery({
    queryKey: ["task-summary-originals", epoch, summary.taskId, summary.id],
    enabled: expanded && hasRange && !complete,
    retry: false,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      const originals: DesktopTaskMessage[] = [];
      let afterSequence: number | undefined;
      do {
        const page = await readInEpoch({ epoch, signal }, () => invokeTool<DesktopTaskSummaryMessages>("tasks.get", {
          taskId: conversationTaskId, summaryId: summary.id, messageLimit: 100,
          ...(conversationTaskId === summary.taskId ? {} : { sourceTaskId: summary.taskId }),
          ...(afterSequence === undefined ? {} : { afterSequence }),
        }));
        if (page.taskId !== summary.taskId || page.summaryId !== summary.id ||
          page.messages.some(message => message.taskId !== summary.taskId || message.sequence < summary.fromSequence! || message.sequence > summary.throughSequence!)) {
          throw new Error("Summary originals belong to another conversation or range.");
        }
        originals.push(...page.messages);
        if (page.nextAfterSequence === null) break;
        if (page.nextAfterSequence <= (afterSequence ?? 0)) throw new Error("Summary originals did not advance.");
        afterSequence = page.nextAfterSequence;
      } while (true);
      beforeChange();
      return originals;
    },
  });
  const originals = summaryOriginals(summary, messages, query.data);
  return <>
    <article className="tasks-message" data-kind="agent" data-summary-id={summary.id} data-testid="task-context-summary">
      <header className="tasks-message-head tasks-summary-head">
        <span>{t("tasks.summary.label")}</span><span aria-hidden="true">·</span>
        <time className="tasks-message-time" dateTime={summary.endedAt} title={formatDateTime(summary.endedAt)}>{formatDateTime(summary.endedAt, "time")}</time>
        {hasRange ? <button type="button" className="tasks-summary-toggle" aria-expanded={expanded} aria-controls={id}
          onClick={() => { beforeChange(); onToggle(); }}>{t(expanded ? "tasks.summary.collapse" : "tasks.summary.expand")} <span aria-hidden="true">{expanded ? "⌄" : "›"}</span></button> : null}
      </header>
      <div className="tasks-md"><AgentMarkdown text={summary.content} /></div>
    </article>
    {expanded && hasRange ? <div id={id} data-testid="task-summary-originals" aria-busy={query.isFetching}>
      {originals.map(message => <MessageItem key={message.id} message={message} conversationTaskId={conversationTaskId} continued={false} announceReceipt={false}
        hasAgent={hasAgent} candidate={candidateIds.has(message.id)} agentNames={agentNames} />)}
      {query.isFetching ? <p className="tasks-message-head" role="status">{t("tasks.summary.loading")}</p> : null}
      {query.isError ? <p className="tasks-message-head" role="alert">{t("tasks.summary.failed")} <button type="button" className="tasks-summary-toggle" onClick={() => { void query.refetch(); }}>{t("tasks.list.retry")}</button></p> : null}
    </div> : null}
  </>;
}
