import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { compareTaskHistoryMessages, type DesktopTaskDetail, type DesktopTaskMessage } from "@sovereign/control-plane-contract";
import { desktopApi } from "../../platform/bridge.js";
import { readFeatureState, writeFeatureState, useFeatureState } from "../../state/feature-state.js";
import { readRuntimeEpoch, useRuntimeEpoch } from "../../state/runtime-state.js";
import { assertTaskDetailIntegrity } from "../../task-detail-integrity.js";

const PAGE = 100;
/** One history operation, including receipt synchronization, must finish or offer a retry. */
const READ_TIMEOUT_MS = 10_000;
/** Bounded acknowledgement refresh: never more pages than the retained history needs. */
const MAX_REFRESH_PAGES = 64;
/** A pending-message action reads at most this many pages; the operator can continue explicitly. */
const MAX_PENDING_PAGES = 8;
const EMPTY: readonly DesktopTaskMessage[] = [];

const count = (detail: DesktopTaskDetail): number => detail.history?.messageCount ?? detail.task.messageCount;
const pendingTotal = (detail: DesktopTaskDetail): number => detail.history?.unreadUserMessageCount ?? detail.task.unreadUserMessageCount;
function order(left: DesktopTaskMessage, right: DesktopTaskMessage): number {
  return left.historyCursor || right.historyCursor || left.taskId !== right.taskId ? compareTaskHistoryMessages(left, right) : left.sequence - right.sequence;
}
function sorted(byId: ReadonlyMap<string, DesktopTaskMessage>): readonly DesktopTaskMessage[] { return [...byId.values()].sort(order); }

/**
 * Union by id where the later argument is fresher. A message keeps its sequence, a sequence keeps
 * its message, and a recorded acknowledgement is never replaced by an unacknowledged copy.
 */
function mergeChecked(base: readonly DesktopTaskMessage[], fresher: readonly DesktopTaskMessage[]): readonly DesktopTaskMessage[] {
  const byId = new Map(base.map((message) => [message.id, message] as const));
  const bySequence = new Map(base.map((message) => [message.taskId + ":" + message.sequence, message.id] as const));
  for (const message of fresher) {
    const known = byId.get(message.id);
    if (known !== undefined && (known.sequence !== message.sequence || known.taskId !== message.taskId || known.createdAt !== message.createdAt)) throw new Error("A history page moved a known message to another sequence.");
    const identity = message.taskId + ":" + message.sequence;
    const owner = bySequence.get(identity);
    if (owner !== undefined && owner !== message.id) throw new Error("A history page reused a known sequence for another message.");
    if (known !== undefined && known.acknowledgedAt !== null && message.acknowledgedAt === null) throw new Error("A history page lost a recorded acknowledgement.");
    byId.set(message.id, message);
    bySequence.set(identity, message.id);
  }
  return sorted(byId);
}

function pendingCount(messages: readonly DesktopTaskMessage[]): number {
  return messages.filter((message) => message.role === "user" && message.acknowledgedAt === null).length;
}

/** Older copies cannot show more waiting messages than the server says the whole task has. */
function assertConsistent(messages: readonly DesktopTaskMessage[], window: DesktopTaskDetail): void {
  if (messages.length > count(window)) throw new Error("Retained history exceeds the task's message counter.");
  if (pendingCount(messages) > pendingTotal(window)) throw new Error("Retained history disagrees with the task's acknowledgement counter.");
}

interface HistoryRead {
  readonly signal: AbortSignal;
  readonly current: () => boolean;
}

function assertCurrentRead({ signal, current }: HistoryRead): void {
  signal.throwIfAborted();
  if (!current()) throw new DOMException("The conversation changed while history was loading.", "AbortError");
}

/** IPC cannot cancel its transport; cancellation ends our wait and discards its eventual reply. */
async function readOlderPage(taskId: string, before: DesktopTaskMessage, context: HistoryRead): Promise<DesktopTaskDetail> {
  assertCurrentRead(context);
  const cursor = before.historyCursor ?? before.sequence;
  if (typeof cursor === "number" && (!Number.isSafeInteger(cursor) || cursor <= 0)) throw new Error("Conversation history has no valid cursor.");
  let onAbort: (() => void) | undefined;
  const interrupted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(context.signal.reason ?? new DOMException("History read cancelled.", "AbortError"));
    context.signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const page = await Promise.race([desktopApi().getTaskDetail(taskId, PAGE, cursor), interrupted]);
    assertCurrentRead(context);
    assertTaskDetailIntegrity(taskId, page);
    if (page.messages.length === 0) throw new Error("An older page was empty before the beginning of the conversation.");
    if (page.messages.length > PAGE) throw new Error("An older page exceeded the requested message limit.");
    if (page.messages.some((message) => order(message, before) >= 0)) throw new Error("An older page returned messages that are not older.");
    return page;
  } finally {
    if (onAbort !== undefined) context.signal.removeEventListener("abort", onAbort);
  }
}

export type PendingMessageLookup =
  | { readonly kind: "found"; readonly messageId: string }
  | { readonly kind: "more" | "none" | "cancelled" }
  | { readonly kind: "error"; readonly message: string };

export interface ConversationHistory {
  readonly messages: readonly DesktopTaskMessage[];
  readonly canLoadOlder: boolean;
  readonly loadingOlder: boolean;
  readonly olderError: string | null;
  /** Loads the next older page, or first re-reads retained pages whose acknowledgements are stale. */
  loadOlder(): Promise<void>;
  /** Read-only bounded lookup, including retained history; never acknowledges or resends. */
  findPending(): Promise<PendingMessageLookup>;
}

/**
 * The newest window comes from the detail query. Older pages are read on request, validated like
 * the window, and kept in memory for this task and runtime generation. Window copies replace
 * retained copies, so an acknowledgement seen once is kept after the message leaves the window.
 * When retained copies disagree with the server's acknowledgement counter, they are re-read
 * when a new window proves them stale; failures require an explicit retry. Everything here is read-only.
 */
export function useConversationHistory(taskId: string, detail: DesktopTaskDetail | null): ConversationHistory {
  const epoch = useRuntimeEpoch();
  const key = `tasks:history:${epoch}:${taskId}${detail?.history ? ":" + detail.history.version : ""}`;
  const [retained] = useFeatureState<readonly DesktopTaskMessage[]>(key, EMPTY);
  const [status, setStatus] = useState<{ readonly key: string; readonly loading: boolean; readonly error: string | null }>({ key, loading: false, error: null });
  const session = useRef({
    key, token: 0, inflight: null as Promise<void> | null, attempted: "",
    controller: null as AbortController | null, phase: null as "older" | "sync" | null, error: null as string | null,
  });
  const latest = useRef({ key, detail });
  latest.current = { key, detail };

  // A different task, runtime generation or unmount abandons in-flight reads; their results are discarded.
  useEffect(() => {
    const previous = session.current;
    previous.controller?.abort();
    session.current = { key, token: previous.token + 1, inflight: null, attempted: "", controller: null, phase: null, error: null };
    setStatus({ key, loading: false, error: null });
    return () => {
      const abandoned = session.current;
      session.current = { ...abandoned, token: abandoned.token + 1, inflight: null, controller: null, phase: null };
      abandoned.controller?.abort();
    };
  }, [key]);

  const view = useMemo((): { readonly messages: readonly DesktopTaskMessage[]; readonly error: string | null } => {
    if (detail === null) return { messages: EMPTY, error: null };
    try {
      assertTaskDetailIntegrity(taskId, detail);
      const messages = retained.length === 0 ? detail.messages : mergeChecked(retained, detail.messages);
      if (messages.length > count(detail)) throw new Error("Retained history exceeds the task's message counter.");
      return { messages, error: null };
    } catch (error) {
      // Do not silently discard accepted history when a newer window conflicts with it.
      return { messages: retained, error: error instanceof Error ? error.message : String(error) };
    }
  }, [detail, retained, taskId]);
  const messages = view.messages;
  const stale = view.error === null && detail !== null && retained.length > 0 && pendingCount(messages) > pendingTotal(detail);

  // Keep window copies (new messages, new acknowledgements) once older history is retained.
  useEffect(() => {
    if (detail === null || retained.length === 0 || view.error !== null) return;
    if (messages.length === retained.length && messages.every((message, index) => message === retained[index])) return;
    writeFeatureState(key, messages);
  }, [detail, key, messages, retained, view.error]);

  const run = useCallback((seekPending = false): Promise<void> => {
    const current = session.current;
    if (current.key !== key || latest.current.key !== key || readRuntimeEpoch() !== epoch) return Promise.resolve();
    if (current.inflight !== null) return current.inflight;
    const window = latest.current.detail;
    if (window === null) return Promise.resolve();
    const token = current.token + 1;
    const controller = new AbortController();
    const owned = () => session.current.token === token && session.current.key === key &&
      latest.current.key === key && readRuntimeEpoch() === epoch;
    const context: HistoryRead = { signal: controller.signal, current: owned };
    session.current = { ...current, token, controller, phase: null, error: null };
    setStatus({ key, loading: true, error: null });
    const deadline = setTimeout(() => controller.abort(new Error("Conversation history read timed out.")), READ_TIMEOUT_MS);
    const work = (async () => {
      // Keep validation and merging inside the handled operation so a retry never throws at the UI.
      assertTaskDetailIntegrity(taskId, window);
      const base = readFeatureState<readonly DesktopTaskMessage[]>(key) ?? EMPTY;
      const visible = base.length === 0 ? window.messages : mergeChecked(base, window.messages);
      const refresh = base.length > 0 && pendingCount(visible) > pendingTotal(window);
      if (visible.length > count(window)) throw new Error("Retained history exceeds the task message counter.");
      if (!refresh && visible.length === count(window)) return;
      session.current = { ...session.current, phase: refresh ? "sync" : "older" };
      let next: readonly DesktopTaskMessage[] = visible;
      if (refresh) {
        // Re-read every retained page below the window, newest first, until the retained start is covered.
        const oldest = visible[0];
        let before = window.messages[0];
        if (before === undefined || oldest === undefined) throw new Error("Conversation history has no cursor.");
        let fresh: readonly DesktopTaskMessage[] = [];
        for (let page = 0; page < MAX_REFRESH_PAGES && order(before, oldest) > 0; page += 1) {
          const result = await readOlderPage(taskId, before, context);
          fresh = mergeChecked(fresh, result.messages);
          before = result.messages[0]!;
        }
        if (order(before, oldest) > 0) throw new Error("Acknowledgement refresh exceeded its bounded page count.");
        next = mergeChecked(mergeChecked(visible, fresh), (latest.current.detail ?? window).messages);
      } else if (!seekPending) {
        const before = visible[0];
        if (before === undefined) return;
        const result = await readOlderPage(taskId, before, context);
        next = mergeChecked(mergeChecked(visible, result.messages), (latest.current.detail ?? window).messages);
      }
      // Looking up a waiting message is explicit and bounded, within this operation's deadline.
      // Each accepted page remains available if a later page fails, so retry resumes from real history.
      if (seekPending) {
        for (let page = 0; page < MAX_PENDING_PAGES; page += 1) {
          const currentWindow = latest.current.detail ?? window;
          next = mergeChecked(next, currentWindow.messages);
          assertConsistent(next, currentWindow);
          if (pendingCount(next) > 0 || pendingTotal(currentWindow) === 0 || next.length === count(currentWindow)) break;
          const before = next[0];
          if (before === undefined) throw new Error("Waiting messages have no retained history cursor.");
          const result = await readOlderPage(taskId, before, context);
          next = mergeChecked(mergeChecked(next, result.messages), (latest.current.detail ?? window).messages);
          assertConsistent(next, latest.current.detail ?? window);
          assertCurrentRead(context);
          writeFeatureState(key, next);
        }
      }
      assertCurrentRead(context);
      assertConsistent(next, latest.current.detail ?? window);
      writeFeatureState(key, next);
      setStatus({ key, loading: false, error: null });
    })().catch((error: unknown) => {
      if (owned()) {
        const message = error instanceof Error ? error.message : String(error);
        session.current = { ...session.current, error: message };
        setStatus({ key, loading: false, error: message });
      }
    }).finally(() => {
      clearTimeout(deadline);
      if (!owned()) return;
      session.current = { ...session.current, inflight: null, controller: null, phase: null };
      setStatus((previous) => (previous.loading ? { ...previous, loading: false } : previous));
    });
    session.current = { ...session.current, inflight: work };
    return work;
  }, [epoch, key, taskId]);

  // Receipt synchronization may supersede an older read, but a failed operation waits for a human retry.
  const signature = detail === null ? "" : `${pendingTotal(detail)}|${detail.messages[0]?.id}|${detail.messages.at(-1)?.id}`;
  useEffect(() => {
    if (!stale || (status.key === key && status.error !== null) || session.current.attempted === signature) return;
    const current = session.current;
    if (current.inflight !== null) {
      if (current.phase !== "older") return;
      session.current = { ...current, token: current.token + 1, inflight: null, controller: null, phase: null };
      current.controller?.abort();
    }
    session.current = { ...session.current, attempted: signature };
    void run();
  }, [key, run, signature, stale, status.error, status.key]);

  const findPending = useCallback(async (): Promise<PendingMessageLookup> => {
    const operation = run(true);
    const token = session.current.token;
    await operation;
    if (session.current.token !== token || session.current.key !== key || latest.current.key !== key || readRuntimeEpoch() !== epoch) return { kind: "cancelled" };
    if (session.current.error !== null) return { kind: "error", message: session.current.error };
    const window = latest.current.detail;
    if (window === null) return { kind: "none" };
    try {
      assertTaskDetailIntegrity(taskId, window);
      const current = mergeChecked(readFeatureState<readonly DesktopTaskMessage[]>(key) ?? EMPTY, window.messages);
      assertConsistent(current, window);
      const found = current.find((message) => message.role === "user" && message.acknowledgedAt === null);
      if (found !== undefined) return { kind: "found", messageId: found.id };
      return { kind: pendingTotal(window) > 0 && current.length < count(window) ? "more" : "none" };
    } catch (error) {
      return { kind: "error", message: error instanceof Error ? error.message : String(error) };
    }
  }, [epoch, key, run, taskId]);

  const own = status.key === key ? status : { loading: false, error: null };
  return {
    messages,
    canLoadOlder: detail !== null && messages.length > 0 && messages.length < count(detail),
    loadingOlder: own.loading,
    olderError: view.error ?? own.error,
    loadOlder: run,
    findPending,
  };
}
