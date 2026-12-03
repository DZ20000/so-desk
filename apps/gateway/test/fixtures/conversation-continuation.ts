import { vi } from "vitest";
import { createNativeConversationAppTools } from "../../src/native-conversation-app-tools.js";
import type { NativeAppToolsCallResult, NativeAppToolsSession } from "../../src/native-conversation-app-tools.js";
import type {
  ConversationContinuationAttempt, ConversationContinuationTarget, NativeConversationAvailability,
} from "../../src/conversation-continuation.js";

export const codexTarget: ConversationContinuationTarget = {
  kind: "codex", threadId: "11111111-1111-4111-8111-111111111111", hostId: "fixture-host",
};
export const chatgptTarget: ConversationContinuationTarget = {
  kind: "chatgpt", threadId: "22222222-2222-4222-8222-222222222222", hostId: null,
};
export function continuationAttempt(target: ConversationContinuationTarget = codexTarget):
  ConversationContinuationAttempt {
  return { attemptId: "attempt-1", taskId: "task-1", userMessageId: "message-1",
    bindingGeneration: 1, target: { ...target }, prompt: "Continue the authorized project.", allowAiwebFallback: true };
}
export function metadata(target: ConversationContinuationTarget, status: unknown = { type: "idle" },
  turnStatus: unknown = "completed", turnId = "fixture-turn-1"): NativeAppToolsCallResult {
  return { isError: false, structuredContent: { schemaVersion: 1,
    thread: { id: target.threadId, kind: target.kind,
      ...(target.hostId === null ? {} : { hostId: target.hostId }), title: "Fixture", status },
    page: { order: "newest_first", limit: 1, nextCursor: null, hasMore: false },
    turns: [{ id: turnId, status: turnStatus, error: null, startedAt: 1, completedAt: 2, durationMs: 1000 }] } };
}
export function nativeFixture(options: {
  target?: ConversationContinuationTarget;
  caller?: ConversationContinuationTarget;
  callerHostExplicit?: boolean;
  noRoutingContext?: boolean;
  availability?: NativeConversationAvailability;
  read?: (input: Readonly<Record<string, unknown>>) => NativeAppToolsCallResult | Promise<NativeAppToolsCallResult>;
  send?: () => NativeAppToolsCallResult | Promise<NativeAppToolsCallResult>;
  list?: NativeAppToolsCallResult;
} = {}) {
  const target = options.target ?? codexTarget;
  const call = vi.fn<NativeAppToolsSession["call"]>(async (name, input) => {
    if (name === "read_thread") return await (options.read?.(input) ?? metadata(target));
    if (name === "list_threads") return options.list ?? { isError: false, structuredContent: { threads: [] } };
    return await (options.send?.() ?? { isError: false, content: [{ type: "text",
      text: JSON.stringify({ threadId: target.threadId }) }] });
  });
  const close = vi.fn(async () => undefined);
  const openSession = vi.fn<() => Promise<NativeAppToolsSession>>(async () => ({ call, close,
    ...(options.noRoutingContext ? {} : { routingContext: {
      caller: { target: options.caller ?? codexTarget, title: "Paired controller", activity: "unknown" as const },
      hostExplicit: options.callerHostExplicit ?? false,
    } }),
  }));
  const availability = vi.fn(async () => options.availability ?? "ready");
  const adapter = createNativeConversationAppTools({ availability, openSession,
    now: () => new Date("2026-01-01T00:00:00.000Z") });
  return { adapter, call, close, openSession, availability,
    sendCalls: () => call.mock.calls.filter(([name]) => name === "send_message_to_thread") };
}
