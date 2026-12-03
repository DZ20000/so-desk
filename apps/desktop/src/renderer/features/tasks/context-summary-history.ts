import { compareTaskHistoryMessages, type DesktopTaskContextSummary, type DesktopTaskMessage } from "@sovereign/control-plane-contract";

export type ConversationEntry =
  | { readonly kind: "message"; readonly message: DesktopTaskMessage }
  | { readonly kind: "summary"; readonly summary: DesktopTaskContextSummary };

export function summaryCovers(summary: DesktopTaskContextSummary, message: Pick<DesktopTaskMessage, "taskId" | "sequence">): boolean {
  return summary.taskId === message.taskId && summary.content.trim().length > 0 && summary.fromSequence !== null && summary.throughSequence !== null &&
    message.sequence >= summary.fromSequence && message.sequence <= summary.throughSequence;
}

/** Completed summaries replace only their recorded range; timestamp-only summaries hide nothing. */
export function conversationEntries(messages: readonly DesktopTaskMessage[], summaries: readonly DesktopTaskContextSummary[]): ConversationEntry[] {
  const completed = summaries.filter(summary => summary.content.trim().length > 0);
  const entries: ConversationEntry[] = [
    ...messages.filter(message => !completed.some(summary => summaryCovers(summary, message)))
      .map(message => ({ kind: "message" as const, message })),
    ...completed.map(summary => ({ kind: "summary" as const, summary })),
  ];
  const merged = new Set([...messages.map(message => message.taskId), ...summaries.map(summary => summary.taskId)]).size > 1 || messages.some(message => message.historyCursor);
  const key = (entry: ConversationEntry) => entry.kind === "message" ? entry.message
    : { createdAt: entry.summary.endedAt, taskId: entry.summary.taskId, sequence: entry.summary.throughSequence ?? 0, id: entry.summary.id };
  return entries.sort((a, b) => {
    if (merged) return compareTaskHistoryMessages(key(a), key(b));
    const sequenceA = a.kind === "message" ? a.message.sequence : a.summary.throughSequence;
    const sequenceB = b.kind === "message" ? b.message.sequence : b.summary.throughSequence;
    if (sequenceA !== null && sequenceB !== null) return sequenceA - sequenceB;
    const timeA = a.kind === "message" ? a.message.createdAt : a.summary.endedAt;
    const timeB = b.kind === "message" ? b.message.createdAt : b.summary.endedAt;
    return Date.parse(timeA) - Date.parse(timeB);
  });
}

export function summaryOriginals(summary: DesktopTaskContextSummary, loaded: readonly DesktopTaskMessage[], archived: readonly DesktopTaskMessage[] = []): DesktopTaskMessage[] {
  const byId = new Map(archived.map(message => [message.id, message]));
  for (const message of loaded) byId.set(message.id, message);
  return [...byId.values()].filter(message => summaryCovers(summary, message)).sort((a, b) => a.sequence - b.sequence);
}
