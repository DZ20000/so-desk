import { describe, expect, it, vi } from "vitest";
import { createNativeConversationContinuationProvider, type NativeConversationContinuationProvider } from "@sovereign/gateway/continuation";
import { fixture, openRegistry, provider, service, TARGET } from "./task-continuation-fixture.js";

const CHAT = { kind: "chatgpt", threadId: "verified-original-chat", hostId: null } as const;
function aiwebSender() {
  return vi.fn<NativeConversationContinuationProvider["sendOnce"]>(async attempt => ({
    status: "accepted", transport: "aiweb",
    receipt: { attemptId: attempt.attemptId, target: attempt.target, acceptedAt: new Date().toISOString(),
      evidence: "aiweb-verified-job-manifest" },
  }));
}

describe("Explicit conditional Task continuation binding", () => {
  it.each([false, true])("lists readonly-only ChatGPT targets only with configured AIWeb: %s", async configured => {
    const f = await fixture({ aiwebFallbackConfigured: configured });
    const direct = { ...CHAT, threadId: "native-capable-chat" };
    f.native.listTargets.mockResolvedValue({ native: "ready", targets: [
      { target: CHAT, title: "Conditional", activity: "idle", nativeRouteSupported: false },
      { target: direct, title: "Native route", activity: "busy" },
    ], nextCursor: "next-page" });
    const page = await f.worker.listTargets({ taskId: f.task.id, kind: "chatgpt" });
    expect(page.targets.map(entry => entry.target)).toEqual(configured ? [CHAT, direct] : [direct]);
    expect(page.nextCursor).toBe("next-page");
    if (configured) expect(page.targets[0]?.nativeRouteSupported).toBe(false);
    f.native.listTargets.mockResolvedValue({ native: "ready", targets: [
      { target: TARGET, title: "Unsupported Codex route", activity: "idle", nativeRouteSupported: false },
      { target: { ...TARGET, threadId: "safe-codex-route" }, title: "Supported Codex route", activity: "idle" },
    ], nextCursor: null });
    expect((await f.worker.listTargets({ taskId: f.task.id, kind: "codex" })).targets.map(entry => entry.target.threadId)).toEqual(["safe-codex-route"]);
    expect(f.native.inspectTarget).not.toHaveBeenCalled(); expect(f.native.sendOnce).not.toHaveBeenCalled();
  });

  it.each([
    { label: "missing runtime configuration", configured: false, allow: true, verified: true, native: "ready", different: false },
    { label: "missing explicit opt-in", configured: true, allow: undefined, verified: true, native: "ready", different: false },
    { label: "explicit opt-out", configured: true, allow: false, verified: true, native: "ready", different: false },
    { label: "unverified identity", configured: true, allow: true, verified: false, native: "ready", different: false },
    { label: "different verified target", configured: true, allow: true, verified: true, native: "ready", different: true },
    { label: "an offline target that cannot be freshly verified", configured: true, allow: true, verified: false, native: "not-running", different: false },
  ] as const)("rejects conditional binding with $label", async choice => {
    const f = await fixture({ aiwebFallbackConfigured: choice.configured });
    f.native.inspectTarget.mockResolvedValue({ target: choice.different ? { ...CHAT, threadId: "another-chat" } : CHAT,
      native: choice.native, activity: "idle", verified: choice.verified, routeSupported: false });
    await expect(f.worker.bind({ taskId: f.task.id, expectedGeneration: 0, target: CHAT,
      ...(choice.allow === undefined ? {} : { allowAiwebFallback: choice.allow }) })).rejects.toMatchObject({ code: "POLICY_DENIED" });
    expect(f.status()).toMatchObject({ generation: 0, binding: null, dispatches: [] });
    expect(f.native.sendOnce).not.toHaveBeenCalled();
  });

  it("rejects an unsupported Codex native route even when AIWeb is configured", async () => {
    const f = await fixture({ aiwebFallbackConfigured: true });
    f.native.inspectTarget.mockResolvedValue({ target: TARGET, native: "ready", activity: "idle", verified: true, routeSupported: false });
    await expect(f.bind()).rejects.toMatchObject({ code: "POLICY_DENIED" });
    await expect(f.worker.bind({ taskId: f.task.id, expectedGeneration: 0, target: TARGET, allowAiwebFallback: true })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(f.status().binding).toBeNull(); expect(f.native.sendOnce).not.toHaveBeenCalled();
  });

  it("persists only an explicitly opted-in exact verified ChatGPT target without sending history or bypassing generation CAS", async () => {
    const f = await fixture({ aiwebFallbackConfigured: true }); f.save("History before binding.");
    f.native.inspectTarget.mockResolvedValue({ target: CHAT, native: "ready", activity: "busy", verified: true, routeSupported: false });
    expect(await f.worker.bind({ taskId: f.task.id, expectedGeneration: 0, target: CHAT, allowAiwebFallback: true }))
      .toMatchObject({ generation: 1, binding: { target: CHAT, allowAiwebFallback: true }, dispatches: [] });
    await expect(f.worker.bind({ taskId: f.task.id, expectedGeneration: 0, target: CHAT, allowAiwebFallback: true })).rejects.toMatchObject({ code: "STALE_HASH" });
    expect(f.status().generation).toBe(1); expect(f.native.sendOnce).not.toHaveBeenCalled();
  });

  it("restores a conditional binding but sends through AIWeb only after the bound desktop is proven not running", async () => {
    const f = await fixture({ aiwebFallbackConfigured: true }); await f.worker.close();
    const native = provider(), web = aiwebSender(); let presence: "ready" | "not-running" = "ready";
    native.inspectTarget.mockImplementation(async target => ({ target, native: presence,
      activity: presence === "ready" ? "idle" : "unknown", verified: presence === "ready", routeSupported: false }));
    const composed = createNativeConversationContinuationProvider({ nativeAdapter: native, aiwebAdapter: { sendOnce: web } });
    const active = service(f.registry, composed, { aiwebFallbackConfigured: true });
    await active.bind({ taskId: f.task.id, expectedGeneration: 0, target: CHAT, allowAiwebFallback: true });
    const before = f.registry.addUserMessage(f.task.id, "The desktop is still running.").messages.at(-1)!;
    await vi.waitFor(() => expect(active.status(f.task.id).dispatches[0]).toMatchObject({ status: "definitelyNotSent", reason: "unsupported" }));
    expect(native.sendOnce).not.toHaveBeenCalled(); expect(web).not.toHaveBeenCalled();
    await active.close(); f.registry.close(); presence = "not-running";
    const registry = openRegistry(f.databasePath), restored = service(registry, composed, { aiwebFallbackConfigured: true });
    expect(restored.status(f.task.id).binding).toMatchObject({ generation: 1, target: CHAT, allowAiwebFallback: true });
    const after = registry.addUserMessage(f.task.id, "Continue after the desktop closed.").messages.at(-1)!;
    await vi.waitFor(() => expect(restored.status(f.task.id).dispatches.find(row => row.userMessageId === after.id))
      .toMatchObject({ status: "accepted", transport: "aiweb", receipt: { target: CHAT, evidence: "aiweb-verified-job-manifest" } }));
    expect(web).toHaveBeenCalledTimes(1); expect(web.mock.calls[0]![0]).toMatchObject({ taskId: f.task.id, userMessageId: after.id, bindingGeneration: 1, target: CHAT, allowAiwebFallback: true });
    expect(restored.status(f.task.id).dispatches.find(row => row.userMessageId === before.id)?.status).toBe("definitelyNotSent");
    expect(registry.listMessages({ taskId: f.task.id }).find(message => message.id === after.id)?.acknowledgedAt).toBeNull();
    expect(native.sendOnce).not.toHaveBeenCalled();
  });

  it("does not reuse a saved opt-in after the restarted runtime loses its trusted AIWeb configuration", async () => {
    const f = await fixture({ aiwebFallbackConfigured: true });
    f.native.inspectTarget.mockResolvedValue({ target: CHAT, native: "ready", activity: "idle", verified: true, routeSupported: false });
    await f.worker.bind({ taskId: f.task.id, expectedGeneration: 0, target: CHAT, allowAiwebFallback: true });
    await f.worker.close(); f.registry.close();
    const native = provider(), web = aiwebSender();
    native.inspectTarget.mockResolvedValue({ target: CHAT, native: "not-running", activity: "unknown", verified: false, routeSupported: false });
    const composed = createNativeConversationContinuationProvider({ nativeAdapter: native, aiwebAdapter: { sendOnce: web } });
    const registry = openRegistry(f.databasePath), restored = service(registry, composed, { aiwebFallbackConfigured: false });
    registry.addUserMessage(f.task.id, "A persisted checkbox cannot replace runtime configuration.");
    await vi.waitFor(() => expect(restored.status(f.task.id).dispatches[0]).toMatchObject({ status: "definitelyNotSent", reason: "not-running" }));
    expect(restored.status(f.task.id)).toMatchObject({ aiwebFallbackConfigured: false, binding: { allowAiwebFallback: true } });
    expect(native.sendOnce).not.toHaveBeenCalled(); expect(web).not.toHaveBeenCalled();
  });
});
