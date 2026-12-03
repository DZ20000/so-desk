import { useCallback, useEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import { useRuntimeEpoch } from "../../state/runtime-state.js";
import { Button, InfoBar } from "../../ui/index.js";
import type { ConversationHistory } from "./history.js";
import type { MessageListHandle } from "./MessageList.js";
import { useConversationNavigationT } from "./conversation-navigation-messages.js";

type Phase = "idle" | "finding" | "target" | "more" | "none" | "error";
interface LookupState { readonly key: string; readonly phase: Phase; readonly messageId: string | null }
export interface PendingMessageNavigation {
  readonly phase: Phase;
  readonly busy: boolean;
  show(): void;
  clear(): void;
}

/** Lookup is bound to one conversation and runtime; late replies never move another conversation. */
export function usePendingMessageNavigation(taskId: string, history: ConversationHistory,
  list: RefObject<MessageListHandle | null>, pendingCount: number): PendingMessageNavigation {
  const epoch = useRuntimeEpoch();
  const key = `${epoch}:${taskId}`;
  const [state, setState] = useState<LookupState>({ key, phase: "idle", messageId: null });
  const request = useRef(0);
  const mounted = useRef(false);
  const latest = useRef(key);
  latest.current = key;
  useEffect(() => {
    mounted.current = true;
    request.current += 1;
    setState({ key, phase: "idle", messageId: null });
    return () => { mounted.current = false; request.current += 1; };
  }, [key]);

  const clear = useCallback(() => { request.current += 1; setState({ key, phase: "idle", messageId: null }); }, [key]);
  const show = useCallback(() => {
    if (!mounted.current || latest.current !== key) return;
    const visible = history.messages.filter((message) => message.role === "user" && message.acknowledgedAt === null);
    // Already accepted history can be located immediately, without a new read.
    if (history.olderError === null && !history.loadingOlder && visible.length <= pendingCount &&
      visible[0] !== undefined && list.current?.scrollToMessage(visible[0].id)) {
      clear();
      return;
    }
    const token = ++request.current;
    const current = () => mounted.current && latest.current === key && request.current === token;
    setState({ key, phase: "finding", messageId: null });
    void history.findPending().then((result) => {
      if (!current()) return;
      if (result.kind === "found") setState({ key, phase: "target", messageId: result.messageId });
      else setState({ key, phase: result.kind === "cancelled" ? "idle" : result.kind, messageId: null });
    }, () => { if (current()) setState({ key, phase: "error", messageId: null }); });
  }, [clear, history, key, list, pendingCount]);

  // Wait for React to commit the newly loaded rows before locating their real DOM node.
  useEffect(() => {
    if (state.key !== key || state.phase !== "target" || state.messageId === null) return;
    const present = history.messages.some((message) => message.id === state.messageId);
    const located = present && list.current?.scrollToMessage(state.messageId);
    setState({ key, phase: located ? "idle" : "error", messageId: null });
  }, [history.messages, key, list, state]);

  const phase = state.key === key ? state.phase : "idle";
  return { phase, busy: phase === "finding" || phase === "target", show, clear };
}

export function PendingMessageFeedback({ navigation, onRefresh }: {
  readonly navigation: PendingMessageNavigation; readonly onRefresh: () => void;
}): ReactElement | null {
  const t = useConversationNavigationT();
  const { phase } = navigation;
  if (phase !== "more" && phase !== "none" && phase !== "error") return null;
  const retry = phase === "none" ? () => { navigation.clear(); onRefresh(); } : navigation.show;
  return (
    <InfoBar tone={phase === "error" ? "error" : "info"} data-testid="pending-message-feedback" data-state={phase}
      action={<Button size="sm" variant="ghost" data-testid="pending-message-retry" onPress={retry}>
        {t(phase === "more" ? "tasks.navigation.continue" : phase === "none" ? "tasks.navigation.refresh" : "tasks.navigation.retry")}
      </Button>}>
      {t(phase === "more" ? "tasks.navigation.more" : phase === "none" ? "tasks.navigation.none" : "tasks.navigation.failed")}
    </InfoBar>
  );
}
