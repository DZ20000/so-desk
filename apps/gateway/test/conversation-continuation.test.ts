import { describe, expect, it, vi } from "vitest";
import { createNativeConversationContinuationProvider } from "../src/conversation-continuation.js";
import type {
  ConversationContinuationResult, NativeConversationContinuationProvider,
} from "../src/conversation-continuation.js";
import { chatgptTarget, codexTarget, continuationAttempt, metadata, nativeFixture } from "./fixtures/conversation-continuation.js";

function fallback() {
  return { sendOnce: vi.fn(async (attempt: ReturnType<typeof continuationAttempt>): Promise<ConversationContinuationResult> =>
    ({ status: "accepted", transport: "aiweb", receipt: { attemptId: attempt.attemptId, target: { ...attempt.target },
      acceptedAt: "2026-01-01T00:00:00.000Z", evidence: "aiweb-verified-job-manifest", externalId: "fixture-job" } })) };
}

describe("native conversation continuation", () => {
  it("is lazy, verifies the exact host and completed turn, and returns transport acceptance only", async () => {
    const native = nativeFixture();
    const aiweb = fallback();
    const provider = createNativeConversationContinuationProvider({ nativeAdapter: native.adapter, aiwebAdapter: aiweb });
    expect(native.availability).not.toHaveBeenCalled();
    expect(native.openSession).not.toHaveBeenCalled();
    const attempt = continuationAttempt();
    await expect(provider.sendOnce(attempt)).resolves.toEqual({ status: "accepted", transport: "native", receipt: {
      attemptId: attempt.attemptId, target: codexTarget, acceptedAt: "2026-01-01T00:00:00.000Z",
      evidence: "native-verified-target-tool-success",
    } });
    expect(native.sendCalls()).toEqual([["send_message_to_thread", {
      threadId: codexTarget.threadId, hostId: codexTarget.hostId, prompt: attempt.prompt,
    }, undefined]]);
    const reads = native.call.mock.calls.filter(([name]) => name === "read_thread").map(([, input]) => input);
    expect(reads).toHaveLength(6); // Inspection and sending each recheck in their own connection.
    expect(reads[0]).toMatchObject({ includeTurns: false, includeOutputs: false, maxOutputCharsPerItem: 0 });
    expect(reads[1]).toMatchObject({ includeTurns: true, turnLimit: 1, itemLimit: 1, maxOutputCharsPerItem: 0 });
    expect(aiweb.sendOnce).not.toHaveBeenCalled();
    expect(native.close).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["thread", { ...codexTarget, threadId: "another-thread" }],
    ["host", { ...codexTarget, hostId: "another-host" }],
    ["kind", { ...chatgptTarget, threadId: codexTarget.threadId }],
    ["missing host", { ...codexTarget, hostId: null }],
  ] as const)("does not send when native metadata has a different %s", async (_label, observed) => {
    const native = nativeFixture({ target: observed });
    const aiweb = fallback();
    const provider = createNativeConversationContinuationProvider({ nativeAdapter: native.adapter, aiwebAdapter: aiweb });
    await expect(provider.sendOnce(continuationAttempt())).resolves.toMatchObject({
      status: "definitelyNotSent", reason: "target-mismatch",
    });
    expect(native.sendCalls()).toHaveLength(0);
    expect(aiweb.sendOnce).not.toHaveBeenCalled();
  });

  it.each([
    ["active", "completed", "busy"],
    ["idle", "inProgress", "busy"],
    ["idle", "interrupted", "interrupted"],
    ["notLoaded", "inProgress", "busy"],
    ["notLoaded", "interrupted", "interrupted"],
    ["notLoaded", "unknown", "unavailable"],
    ["idle", "unknown", "unavailable"],
  ])("does not interrupt status %s / turn %s", async (status, turnStatus, reason) => {
    const native = nativeFixture({ read: () => metadata(codexTarget, { type: status }, turnStatus) });
    await expect(native.adapter.sendOnce(continuationAttempt())).resolves.toEqual({ status: "definitelyNotSent", reason });
    expect(native.sendCalls()).toHaveLength(0);
  });

  it("does not interpret empty or missing turn summaries as completion", async () => {
    const native = nativeFixture({ read: input => input.includeTurns === false ? metadata(codexTarget) :
      { isError: false, structuredContent: { thread: { id: codexTarget.threadId, kind: "codex",
        hostId: codexTarget.hostId, status: "idle" }, turns: [] } } });
    await expect(native.adapter.sendOnce(continuationAttempt())).resolves.toEqual({
      status: "definitelyNotSent", reason: "unavailable",
    });
    expect(native.sendCalls()).toHaveLength(0);
  });

  it("rechecks identity and activity after an earlier inspection", async () => {
    let metadataReads = 0;
    const native = nativeFixture({ read: () =>
      metadata(++metadataReads > 3 ? { ...codexTarget, hostId: "changed-host" } : codexTarget) });
    const provider = createNativeConversationContinuationProvider({ nativeAdapter: native.adapter });
    await expect(provider.sendOnce(continuationAttempt())).resolves.toMatchObject({
      status: "definitelyNotSent", reason: "target-mismatch",
    });
    expect(native.sendCalls()).toHaveLength(0);
  });

  it.each(["rejected", "missing success flag", "missing target receipt", "conflicting receipt", "receipt kind", "receipt host", "throw", "different receipt target"] as const)(
    "keeps %s after send unknown without fallback or replay", async mode => {
      const native = nativeFixture({ send: () => {
        if (mode === "throw") throw new Error("Broken pipe after invocation");
        if (mode === "rejected") return { isError: true };
        if (mode === "missing success flag") return { content: [{ type: "text", text: "maybe" }] };
        if (mode === "missing target receipt") return { isError: false, content: [{ type: "text", text: "Accepted" }] };
        if (mode === "conflicting receipt") return { isError: false, structuredContent: {
          threadId: "other-thread", thread: { id: codexTarget.threadId },
        } };
        if (mode === "receipt kind") return { isError: false, structuredContent: {
          threadId: codexTarget.threadId, kind: "chatgpt",
        } };
        if (mode === "receipt host") return { isError: false, structuredContent: {
          threadId: codexTarget.threadId, hostId: "other-host",
        } };
        return { isError: false, structuredContent: { threadId: "other-thread" } };
      } });
      const aiweb = fallback();
      const provider = createNativeConversationContinuationProvider({ nativeAdapter: native.adapter, aiwebAdapter: aiweb });
      await expect(provider.sendOnce(continuationAttempt())).resolves.toMatchObject({
        status: "unknown", transport: "native", attemptId: "attempt-1",
      });
      expect(native.sendCalls()).toHaveLength(1);
      expect(aiweb.sendOnce).not.toHaveBeenCalled();
    });

  it("keeps verified acceptance when closing only its adapter process fails", async () => {
    const native = nativeFixture();
    native.close.mockRejectedValue(new Error("Already closed"));
    await expect(native.adapter.sendOnce(continuationAttempt())).resolves.toMatchObject({
      status: "accepted", transport: "native",
    });
    expect(native.sendCalls()).toHaveLength(1);
  });

  it("passes cancellation through and never sends after a cancelled preflight", async () => {
    const controller = new AbortController();
    const native = nativeFixture({ read: () => { controller.abort(); return metadata(codexTarget); } });
    await expect(native.adapter.sendOnce(continuationAttempt(), { signal: controller.signal })).resolves.toEqual({
      status: "definitelyNotSent", reason: "cancelled",
    });
    expect(native.sendCalls()).toHaveLength(0);
    expect(native.call.mock.calls[0]?.[2]?.signal).toBe(controller.signal);
  });

  it("treats cancellation during send as unknown", async () => {
    const controller = new AbortController();
    const native = nativeFixture({ send: () => { controller.abort(); throw new Error("Cancelled after send"); } });
    await expect(native.adapter.sendOnce(continuationAttempt(), { signal: controller.signal })).resolves.toMatchObject({
      status: "unknown", transport: "native",
    });
    expect(native.sendCalls()).toHaveLength(1);
  });

  it("rejects a Codex-caller ChatGPT route before a host could redirect it to a fork", async () => {
    const native = nativeFixture({ target: chatgptTarget });
    await expect(native.adapter.inspectTarget(chatgptTarget)).resolves.toMatchObject({
      native: "ready", verified: true, routeSupported: false,
    });
    await expect(native.adapter.sendOnce(continuationAttempt(chatgptTarget))).resolves.toEqual({
      status: "definitelyNotSent", reason: "unsupported",
    });
    expect(native.sendCalls()).toHaveLength(0);
    expect(native.call.mock.calls.every(([name, input]) => name === "read_thread" && input.includeTurns === false)).toBe(true);
  });

  it("lists distinct sources and exact host IDs without exposing previews or project paths", async () => {
    const native = nativeFixture({ read: input => metadata(input.threadId === chatgptTarget.threadId ? chatgptTarget : codexTarget),
      list: { isError: false, structuredContent: { threads: [
      { id: codexTarget.threadId, kind: "codex", hostId: codexTarget.hostId, title: "Same title", status: "idle",
        preview: "private content", cwd: "private path" },
      { id: "other", kind: "codex", hostId: "other-host", title: "Same title", status: "idle" },
      { id: chatgptTarget.threadId, kind: "chatgpt", title: "Same title", status: "idle" },
      { id: "missing-host", kind: "codex", title: "Same title", status: "idle" },
    ], nextCursor: "next-page" } } });
    await expect(native.adapter.listTargets("codex", { hostId: "fixture-host", limit: 4 })).resolves.toEqual({
      native: "ready", targets: [{ target: codexTarget, title: "Same title", activity: "idle" }],
      nextCursor: "next-page",
    });
    expect(native.call.mock.calls[0]?.slice(0, 2)).toEqual(["list_threads", {
      mode: "history", source: "codex", hostId: "fixture-host", limit: 4,
    }]);
    const chat = await native.adapter.listTargets("chatgpt");
    expect(chat).toMatchObject({ native: "ready", targets: [{ target: chatgptTarget, title: "Fixture",
      activity: "idle", nativeRouteSupported: false }],
      reason: expect.stringContaining("does not support native sending") });
    expect(native.call.mock.calls.at(-1)?.slice(0, 2)).toEqual(["read_thread", {
      threadId: chatgptTarget.threadId, includeTurns: false, includeOutputs: false, maxOutputCharsPerItem: 0,
    }]);
    expect(native.sendCalls()).toHaveLength(0);
  });
  it.each(["idle", "notLoaded"])("allows verified %s with the same completed latest turn twice", async status => {
    const native = nativeFixture({ read: () => metadata(codexTarget, { type: status }) });
    await expect(native.adapter.sendOnce(continuationAttempt())).resolves.toMatchObject({
      status: "accepted", receipt: { target: codexTarget },
    });
    expect(native.call.mock.calls.map(([name]) => name)).toEqual([
      "read_thread", "read_thread", "read_thread", "send_message_to_thread",
    ]);
  });

  it.each([
    ["new turn", "unavailable"], ["busy", "busy"], ["unknown", "unavailable"],
    ["host", "target-mismatch"], ["missing identity", "unavailable"], ["oldest page", "unavailable"],
  ])("does not send after the last preflight shows %s", async (change, reason) => {
    let reads = 0;
    const native = nativeFixture({ read: () => {
      if (++reads < 3) return metadata(codexTarget, { type: "notLoaded" });
      return { isError: false, structuredContent: {
        thread: { id: codexTarget.threadId, kind: "codex",
          hostId: change === "host" ? "different-host" : codexTarget.hostId,
          status: { type: change === "busy" ? "active" : change === "unknown" ? "systemError" : "notLoaded" } },
        page: { order: change === "oldest page" ? "oldest_first" : "newest_first" },
        turns: [{ id: change === "missing identity" ? undefined : change === "new turn" ? "new-turn" : "fixture-turn-1",
          status: "completed" }],
      } };
    } });
    await expect(native.adapter.sendOnce(continuationAttempt())).resolves.toEqual({ status: "definitelyNotSent", reason });
    expect(native.sendCalls()).toHaveLength(0);
  });

  it("does not infer independent caller ancestry from missing metadata", async () => {
    const native = nativeFixture({ noRoutingContext: true });
    await expect(native.adapter.sendOnce(continuationAttempt())).resolves.toEqual({
      status: "definitelyNotSent", reason: "unsupported",
    });
    expect(native.call).not.toHaveBeenCalled();
    expect((await native.adapter.listTargets("codex")).targets).toEqual([]);
  });

  it("excludes other same-host targets from discovery and rejects explicit unsupported bindings", async () => {
    const other = { ...codexTarget, threadId: "same-host-other-thread" };
    const native = nativeFixture({ target: other, list: { isError: false, structuredContent: { threads: [
      { id: other.threadId, kind: "codex", hostId: other.hostId, title: "Other", status: "idle" },
    ], nextCursor: null } } });
    const provider = createNativeConversationContinuationProvider({ nativeAdapter: native.adapter });
    await expect(provider.inspectTarget(other)).resolves.toMatchObject({
      verified: false, routeSupported: false, reason: expect.stringContaining("cannot prove exact routing"),
    });
    await expect(provider.sendOnce(continuationAttempt(other))).resolves.toEqual({
      status: "definitelyNotSent", reason: "unsupported",
    });
    expect((await provider.listTargets("codex")).targets.map(entry => entry.target)).toEqual([codexTarget]);
    expect(native.sendCalls()).toHaveLength(0);
  });

  it("allows a verified explicit different-host route without omitting caller metadata", async () => {
    const other = { ...codexTarget, threadId: "remote-original-thread", hostId: "remote-host" };
    const native = nativeFixture({ target: other, callerHostExplicit: true });
    await expect(native.adapter.sendOnce(continuationAttempt(other))).resolves.toMatchObject({
      status: "accepted", receipt: { target: other },
    });
    expect(native.sendCalls()[0]?.[1]).toEqual({ threadId: other.threadId, hostId: other.hostId,
      prompt: "Continue the authorized project." });
    const unknownCallerHost = nativeFixture({ target: other });
    await expect(unknownCallerHost.adapter.sendOnce(continuationAttempt(other))).resolves.toEqual({
      status: "definitelyNotSent", reason: "unsupported",
    });
    expect(unknownCallerHost.sendCalls()).toHaveLength(0);
  });

  it("rechecks the paired caller in the sending connection before any side effect", async () => {
    const native = nativeFixture();
    const context = { caller: { target: codexTarget, title: "Controller", activity: "idle" as const }, hostExplicit: true };
    native.openSession.mockResolvedValueOnce({ call: native.call, close: native.close, routingContext: context });
    native.openSession.mockResolvedValueOnce({ call: native.call, close: native.close,
      routingContext: { ...context, caller: { ...context.caller, target: { ...codexTarget, threadId: "repaired-controller" } } } });
    await expect(createNativeConversationContinuationProvider({ nativeAdapter: native.adapter })
      .sendOnce(continuationAttempt())).resolves.toEqual({ status: "definitelyNotSent", reason: "unsupported" });
    expect(native.sendCalls()).toHaveLength(0);
  });

  it("lists only ChatGPT candidates whose exact read-only metadata was verified", async () => {
    const native = nativeFixture({
      list: { isError: false, structuredContent: { threads: [
        { id: chatgptTarget.threadId, kind: "chatgpt", title: "Candidate", status: "idle" },
        { id: "identity-mismatch", kind: "chatgpt", title: "Candidate", status: "idle" },
        { id: "denied-thread", kind: "chatgpt", title: "Candidate", status: "idle" },
        { id: "invalid-host", kind: "chatgpt", hostId: "codex-host", title: "Candidate", status: "idle" },
      ], nextCursor: "next-page" } },
      read: input => {
        if (input.threadId === chatgptTarget.threadId) return metadata(chatgptTarget);
        if (input.threadId === "identity-mismatch") return metadata({ ...chatgptTarget, threadId: "different" });
        throw new Error("Metadata access denied");
      },
    });
    await expect(native.adapter.listTargets("chatgpt")).resolves.toMatchObject({
      native: "ready", nextCursor: "next-page", targets: [{
        target: chatgptTarget, title: "Fixture", nativeRouteSupported: false,
      }],
    });
    const reads = native.call.mock.calls.filter(([name]) => name === "read_thread");
    expect(reads).toHaveLength(3);
    expect(reads.every(([, input]) => input.includeTurns === false && input.maxOutputCharsPerItem === 0)).toBe(true);
    expect(native.sendCalls()).toHaveLength(0);
  });

  it("keeps an identity mismatch unverified and never treats it as an immediate browser fallback", async () => {
    const native = nativeFixture({ target: { ...chatgptTarget, threadId: "different-chat" } });
    const aiweb = fallback();
    const provider = createNativeConversationContinuationProvider({ nativeAdapter: native.adapter, aiwebAdapter: aiweb });
    await expect(provider.inspectTarget(chatgptTarget)).resolves.toMatchObject({
      native: "ready", verified: false, routeSupported: false,
    });
    await expect(provider.sendOnce(continuationAttempt(chatgptTarget))).resolves.toEqual({
      status: "definitelyNotSent", reason: "unsupported",
    });
    expect(native.sendCalls()).toHaveLength(0);
    expect(aiweb.sendOnce).not.toHaveBeenCalled();
  });

});

describe("native-first continuation routing", () => {
  it.each(["unpaired", "unknown"] as const)("does not convert native %s into a browser outage", async state => {
    const native = nativeFixture({ availability: state });
    const aiweb = fallback();
    const provider = createNativeConversationContinuationProvider({ nativeAdapter: native.adapter, aiwebAdapter: aiweb });
    await expect(provider.sendOnce(continuationAttempt(chatgptTarget))).resolves.toMatchObject({ status: "definitelyNotSent" });
    expect(aiweb.sendOnce).not.toHaveBeenCalled();
    expect(native.openSession).not.toHaveBeenCalled();
  });

  it("uses AIWeb only for an explicitly allowed existing ChatGPT target after proven not-running", async () => {
    const native = nativeFixture({ availability: "not-running" });
    const aiweb = fallback();
    const provider = createNativeConversationContinuationProvider({ nativeAdapter: native.adapter, aiwebAdapter: aiweb });
    await expect(provider.sendOnce(continuationAttempt(chatgptTarget))).resolves.toMatchObject({
      status: "accepted", transport: "aiweb", receipt: { target: chatgptTarget, attemptId: "attempt-1" },
    });
    expect(aiweb.sendOnce).toHaveBeenCalledTimes(1);
    expect(native.openSession).not.toHaveBeenCalled();
  });


  it("makes a verified ChatGPT fallback binding usable only after positive native shutdown evidence", async () => {
    const native = nativeFixture({ target: chatgptTarget });
    const aiweb = fallback();
    const provider = createNativeConversationContinuationProvider({ nativeAdapter: native.adapter, aiwebAdapter: aiweb });
    await expect(provider.inspectTarget(chatgptTarget)).resolves.toMatchObject({
      target: chatgptTarget, native: "ready", verified: true, routeSupported: false,
    });
    await expect(provider.sendOnce(continuationAttempt(chatgptTarget))).resolves.toEqual({
      status: "definitelyNotSent", reason: "unsupported",
    });
    expect(aiweb.sendOnce).not.toHaveBeenCalled();
    native.availability.mockResolvedValue("unknown");
    await expect(provider.sendOnce({ ...continuationAttempt(chatgptTarget), attemptId: "unknown-presence" }))
      .resolves.toEqual({ status: "definitelyNotSent", reason: "unavailable" });
    expect(aiweb.sendOnce).not.toHaveBeenCalled();
    native.availability.mockResolvedValue("not-running");
    await expect(provider.sendOnce({ ...continuationAttempt(chatgptTarget), attemptId: "after-native-exit" }))
      .resolves.toMatchObject({ status: "accepted", transport: "aiweb",
        receipt: { target: chatgptTarget, attemptId: "after-native-exit" } });
    expect(aiweb.sendOnce).toHaveBeenCalledTimes(1);
    expect(native.sendCalls()).toHaveLength(0);
  });

  it("keeps Codex, disabled fallback, and unconfigured fallback on the native route", async () => {
    const native = nativeFixture({ availability: "not-running" });
    const aiweb = fallback();
    const provider = createNativeConversationContinuationProvider({ nativeAdapter: native.adapter, aiwebAdapter: aiweb });
    await expect(provider.sendOnce(continuationAttempt())).resolves.toEqual({ status: "definitelyNotSent", reason: "not-running" });
    await expect(provider.sendOnce({ ...continuationAttempt(chatgptTarget), allowAiwebFallback: false })).resolves.toEqual({
      status: "definitelyNotSent", reason: "not-running",
    });
    await expect(createNativeConversationContinuationProvider({ nativeAdapter: native.adapter })
      .sendOnce(continuationAttempt(chatgptTarget))).resolves.toEqual({ status: "definitelyNotSent", reason: "not-running" });
    expect(aiweb.sendOnce).not.toHaveBeenCalled();
  });

  it("rejects a transport receipt for a different binding", async () => {
    const native = nativeFixture({ availability: "not-running" });
    const aiweb = fallback();
    aiweb.sendOnce.mockResolvedValue({ status: "accepted", transport: "aiweb", receipt: {
      attemptId: "attempt-1", target: { ...chatgptTarget, threadId: "different" },
      acceptedAt: "2026-01-01T00:00:00.000Z", evidence: "aiweb-verified-job-manifest",
    } });
    await expect(createNativeConversationContinuationProvider({ nativeAdapter: native.adapter, aiwebAdapter: aiweb })
      .sendOnce(continuationAttempt(chatgptTarget))).resolves.toMatchObject({ status: "unknown", transport: "aiweb" });
    expect(aiweb.sendOnce).toHaveBeenCalledTimes(1);
  });

  it("freezes the bound target and body while inspection is in flight", async () => {
    let inspected!: () => void;
    const entered = new Promise<void>(resolve => { inspected = resolve; });
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    const native = nativeFixture({ target: codexTarget });
    const wrapped: NativeConversationContinuationProvider = {
      ...native.adapter,
      async inspectTarget(target) { inspected(); await ready; return await native.adapter.inspectTarget(target); },
    };
    const input = { ...continuationAttempt(codexTarget), target: { ...codexTarget } };
    const pending = createNativeConversationContinuationProvider({ nativeAdapter: wrapped }).sendOnce(input);
    await entered;
    input.target.threadId = "reassigned-target";
    input.prompt = "mutated prompt";
    release();
    await expect(pending).resolves.toMatchObject({ status: "accepted", receipt: { target: codexTarget } });
    expect(native.sendCalls()[0]?.[1]).toMatchObject({ threadId: codexTarget.threadId,
      prompt: "Continue the authorized project." });
  });

  it("refuses invalid or already cancelled attempts without opening either route", async () => {
    const native = nativeFixture();
    const aiweb = fallback();
    const provider = createNativeConversationContinuationProvider({ nativeAdapter: native.adapter, aiwebAdapter: aiweb });
    await expect(provider.sendOnce({ ...continuationAttempt(), bindingGeneration: 0 })).resolves.toEqual({
      status: "definitelyNotSent", reason: "invalid-attempt",
    });
    await expect(provider.sendOnce({ ...continuationAttempt(), target: { ...codexTarget, hostId: null } }))
      .resolves.toEqual({ status: "definitelyNotSent", reason: "invalid-attempt" });
    await expect(provider.sendOnce({ ...continuationAttempt(), target: { ...chatgptTarget, hostId: "wrong-host" } }))
      .resolves.toEqual({ status: "definitelyNotSent", reason: "invalid-attempt" });
    await expect(provider.sendOnce(continuationAttempt(), { signal: AbortSignal.abort() })).resolves.toEqual({
      status: "definitelyNotSent", reason: "cancelled",
    });
    expect(native.availability).not.toHaveBeenCalled();
    expect(aiweb.sendOnce).not.toHaveBeenCalled();
  });
});
