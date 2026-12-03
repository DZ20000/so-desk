import { expect, it, vi } from "vitest";
import { fixture } from "./task-continuation-fixture.js";

const CHAT = { kind: "chatgpt" as const, threadId: "01234567-89ab-cdef-0123-456789abcdef", hostId: null };
const URL = "https://chatgpt.com/c/" + CHAT.threadId;
const CODEX = { kind: "codex" as const, threadId: CHAT.threadId, hostId: "verified-host" };

it.each([CHAT, CODEX])("registers a successful verified $kind binding without claiming delivery or changing Task activity", async target => {
  const f = await fixture({ aiwebFallbackConfigured: true });
  f.native.inspectTarget.mockImplementation(async target => ({ target, native: "ready", activity: "busy", verified: true, routeSupported: false }));
  if (target.kind === "codex") f.native.inspectTarget.mockImplementation(async target => ({ target, native: "ready", activity: "busy", verified: true, routeSupported: true }));
  f.native.listTargets.mockResolvedValue({ native: "ready", targets: [{ target, title: "Listing is not registration", activity: "busy" }], nextCursor: null });
  await f.worker.listTargets({ taskId: f.task.id, kind: target.kind });
  const before = f.registry.detail(f.task.id), projects = f.registry.snapshot().projects;
  expect(before.relatedConversations).toBeUndefined();
  const result = await f.worker.bind({ taskId: f.task.id, expectedGeneration: 0, target, allowAiwebFallback: target.kind === "chatgpt" });
  expect(result.binding?.target).toEqual(target);
  const url = target.kind === "chatgpt" ? URL : "codex://threads/" + target.threadId;
  const links = f.registry.detail(f.task.id).relatedConversations;
  expect(links).toMatchObject([{ kind: target.kind, url, title: url, lastUsedAt: result.binding?.boundAt }]);
  expect(f.registry.detail(f.task.id).task).toEqual(before.task);
  expect(f.registry.detail(f.task.id).messages).toEqual(before.messages);
  expect(f.registry.snapshot().projects).toEqual(projects);
  f.status(); f.registry.detail(f.task.id);
  f.worker.unbind({ taskId: f.task.id, expectedGeneration: result.generation });
  expect(f.registry.detail(f.task.id).relatedConversations).toEqual(links);
  expect(f.status().binding).toBeNull();
  expect(f.native.sendOnce).not.toHaveBeenCalled();
  console.log(JSON.stringify({ verifiedBindingSucceeded: true, url, relatedCount: links?.length, messagesSent: 0, taskActivityUnchanged: true }));
});

it("does not register unverified, mismatched-host or stale-generation binding attempts", async () => {
  const f = await fixture();
  f.native.inspectTarget.mockImplementation(async target => ({ target, native: "ready", activity: "idle", verified: false }));
  await expect(f.bind(CODEX)).rejects.toMatchObject({ code: "POLICY_DENIED" });
  f.native.inspectTarget.mockImplementation(async target => ({ target: { ...target, hostId: "another-host" }, native: "ready", activity: "idle", verified: true }));
  await expect(f.bind(CODEX)).rejects.toMatchObject({ code: "POLICY_DENIED" });
  f.native.inspectTarget.mockImplementation(async target => ({ target, native: "ready", activity: "idle", verified: true }));
  await expect(f.worker.bind({ taskId: f.task.id, expectedGeneration: 9, target: CODEX })).rejects.toMatchObject({ code: "STALE_HASH" });
  expect(f.registry.detail(f.task.id).relatedConversations).toBeUndefined();
});

it.each(["accepted", "unknown", "definitelyNotSent"] as const)("handles %s delivery without promoting uncertain use", async outcome => {
  const f = await fixture(); await f.bind(CODEX);
  const boundUrl = "codex://threads/" + CODEX.threadId;
  f.registry.registerRelatedConversation(f.task.id, { kind: "codex", url: boundUrl, title: "Known native title" });
  f.registry.registerRelatedConversation(f.task.id, { kind: "chatgpt", url: URL, title: "Another real association" });
  const before = f.registry.detail(f.task.id).relatedConversations;
  if (outcome === "unknown") f.native.sendOnce.mockImplementation(async attempt => ({ status: "unknown", transport: "native", attemptId: attempt.attemptId, reason: "Uncertain outcome" }));
  if (outcome === "definitelyNotSent") f.native.sendOnce.mockResolvedValue({ status: "definitelyNotSent", reason: "unsupported" });
  f.save();
  await vi.waitFor(() => expect(f.status().dispatches[0]?.status).toBe(outcome));
  const after = f.registry.detail(f.task.id).relatedConversations;
  if (outcome === "accepted") {
    expect(after?.[0]).toMatchObject({ url: boundUrl, title: "Known native title" });
    expect(Date.parse(after![0]!.lastUsedAt)).toBeGreaterThan(Date.parse(before![0]!.lastUsedAt));
  } else expect(after).toEqual(before);
});
