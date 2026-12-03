import { describe, expect, it, vi } from "vitest";
import type { DesktopTaskDetail } from "../../../src/shared.js";
import { createTaskMessageDomain, type TaskMessageResendOptions } from "../../../src/renderer/features/tasks/domain/index.js";
import { deferred, detail, message } from "./fixtures.js";

describe("Task message identity, locks and draft versions", () => {
  it("keeps one synchronous per-task send lock when the route unsubscribes and remounts", async () => {
    const domain = createTaskMessageDomain(); const response = deferred<DesktopTaskDetail>();
    const api = { sendTaskUserMessage: vi.fn(() => response.promise) };
    domain.edit("task-a", "  Exact instruction  ");
    const unsubscribe = domain.subscribe("task-a", vi.fn());
    const pending = domain.send("task-a", detail("task-a"), api);
    unsubscribe();
    const remounted = domain.get("task-a");
    expect(remounted.send.phase).toBe("sending");
    expect(await domain.send("task-a", detail("task-a"), api)).toMatchObject({ kind: "blocked", reason: "sending" });
    expect(api.sendTaskUserMessage).toHaveBeenCalledExactlyOnceWith("task-a", "Exact instruction");
    response.resolve(detail("task-a", [message("task-a", 1, "Exact instruction")]));
    expect(await pending).toMatchObject({ kind: "saved", taskId: "task-a", receipt: { id: "task-a-message-1" } });
    expect(domain.get("task-a").draft.text).toBe("");
  });
  it("keeps independent drafts and simultaneous explicit sends for two task ids", async () => {
    const domain = createTaskMessageDomain(); const a = deferred<DesktopTaskDetail>(); const b = deferred<DesktopTaskDetail>();
    const api = { sendTaskUserMessage: vi.fn((id: string) => id === "a" ? a.promise : b.promise) };
    domain.edit("a", "instruction a"); domain.edit("b", "instruction b");
    const sendA = domain.send("a", detail("a"), api); const sendB = domain.send("b", detail("b"), api);
    b.resolve(detail("b", [message("b", 1, "instruction b")])); await sendB;
    expect(domain.get("a").send.phase).toBe("sending");
    expect(domain.get("a").draft.text).toBe("instruction a");
    expect(domain.get("b").draft.text).toBe("");
    a.resolve(detail("a", [message("a", 1, "instruction a")])); await sendA;
    expect(api.sendTaskUserMessage.mock.calls).toEqual([["a", "instruction a"], ["b", "instruction b"]]);
    expect(domain.get("b").send.phase).toBe("saved");
  });
  it("preserves a newly edited draft even if its text returns to the exact previous value", async () => {
    const domain = createTaskMessageDomain(); const response = deferred<DesktopTaskDetail>();
    const api = { sendTaskUserMessage: vi.fn(() => response.promise) };
    domain.edit("a", "same"); const revision = domain.get("a").draft.revision;
    const pending = domain.send("a", detail("a"), api);
    domain.edit("a", "new edit"); domain.edit("a", "same");
    response.resolve(detail("a", [message("a", 1, "same")])); await pending;
    expect(domain.get("a").draft).toEqual({ text: "same", attachments: [], revision: revision + 2 });
    expect(domain.get("a").send.phase).toBe("saved");
  });
  it("rejects invalid input or a foreign baseline before dispatch and preserves raw text", async () => {
    const domain = createTaskMessageDomain(); const api = { sendTaskUserMessage: vi.fn() };
    domain.edit("a", "   ");
    expect(await domain.send("a", detail("a"), api)).toMatchObject({ kind: "rejected", reason: "empty" });
    domain.edit("a", "x".repeat(8001));
    expect(await domain.send("a", detail("a"), api)).toMatchObject({ kind: "rejected", reason: "too-long" });
    domain.edit("a", "keep me");
    expect(await domain.send("a", detail("b"), api)).toMatchObject({ kind: "rejected", reason: "invalid-baseline" });
    expect(domain.get("a").draft.text).toBe("keep me");
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
  });
  it.each(["foreign", "missing", "ambiguous", "old-only"] as const)("keeps uncertainty for a %s write snapshot", async kind => {
    const domain = createTaskMessageDomain(); domain.edit("a", "instruction");
    const existing = message("a", 1, "instruction"); const baseline = detail("a", [existing]);
    const result = kind === "foreign" ? detail("b", [message("b", 2, "instruction")]) :
      kind === "missing" ? detail("a", [existing, message("a", 2, "a different instruction")]) :
      kind === "ambiguous" ? detail("a", [existing, message("a", 2, "instruction"), message("a", 3, "instruction")]) : baseline;
    const api = { sendTaskUserMessage: vi.fn(async () => result) };
    expect((await domain.send("a", baseline, api)).kind).toBe("uncertain");
    expect(domain.get("a").draft.text).toBe("instruction");
    expect(await domain.send("a", baseline, api)).toMatchObject({ kind: "blocked", reason: "review-required" });
    expect(api.sendTaskUserMessage).toHaveBeenCalledOnce();
  });
  it("does not let an observer failure rewrite a real saved receipt as delivery uncertainty", async () => {
    const domain = createTaskMessageDomain(); domain.edit("a", "instruction");
    domain.subscribe("a", () => { throw new Error("Observer disposed"); });
    const api = { sendTaskUserMessage: vi.fn(async () => detail("a", [message("a", 1, "instruction")])) };
    expect((await domain.send("a", detail("a"), api)).kind).toBe("saved");
    expect(domain.get("a").draft.text).toBe("");
  });
});

describe("Uncertain delivery requires explicit review and resend", () => {
  it("never retries a rejected bridge promise and treats later matching acknowledged history only as a candidate", async () => {
    const domain = createTaskMessageDomain({ now: () => Date.UTC(2026, 0, 1) }); domain.edit("a", "instruction");
    const api = { sendTaskUserMessage: vi.fn(async () => { throw new Error("Connection ended after dispatch"); }) };
    const result = await domain.send("a", detail("a"), api);
    expect(result).toMatchObject({ kind: "uncertain", reason: "transport" });
    if (result.kind !== "uncertain") throw new Error("Expected uncertainty");
    const observed = message("a", 1, "instruction", { acknowledgedAt: "2026-01-01T00:00:10.000Z" });
    const review = domain.review("a", result.attemptId, detail("a", [observed]));
    expect(review.kind).toBe("reviewed");
    if (review.kind !== "reviewed") throw new Error("Expected review");
    expect(review.review.candidates).toEqual([observed]);
    expect(domain.get("a").send.phase).toBe("uncertain");
    expect(domain.get("a").draft.text).toBe("instruction");
    await domain.send("a", detail("a", [observed]), api);
    expect(api.sendTaskUserMessage).toHaveBeenCalledOnce();
  });
  it("requires the current review token and explicit duplicate-risk acceptance before exactly one resend", async () => {
    const domain = createTaskMessageDomain(); domain.edit("a", "instruction");
    const observed = message("a", 1, "instruction");
    const api = { sendTaskUserMessage: vi.fn().mockRejectedValueOnce(new Error("Timeout"))
      .mockResolvedValueOnce(detail("a", [observed, message("a", 2, "instruction")])) };
    const first = await domain.send("a", detail("a"), api);
    if (first.kind !== "uncertain") throw new Error("Expected uncertainty");
    expect(await domain.resend("a", { reviewToken: "", acceptDuplicateRisk: true }, api)).toMatchObject({ kind: "blocked", reason: "review-required" });
    const review = domain.review("a", first.attemptId, detail("a", [observed]));
    if (review.kind !== "reviewed") throw new Error("Expected review");
    expect(await domain.resend("a", { reviewToken: "obsolete", acceptDuplicateRisk: true }, api)).toMatchObject({ kind: "blocked", reason: "stale-review" });
    expect(await domain.resend("a", { reviewToken: review.review.token, acceptDuplicateRisk: false } as unknown as TaskMessageResendOptions, api))
      .toMatchObject({ kind: "blocked", reason: "duplicate-risk-not-accepted" });
    expect(api.sendTaskUserMessage).toHaveBeenCalledTimes(1);
    expect(await domain.resend("a", { reviewToken: review.review.token, acceptDuplicateRisk: true }, api))
      .toMatchObject({ kind: "saved", receipt: { id: "a-message-2" } });
    expect(api.sendTaskUserMessage).toHaveBeenCalledTimes(2);
    expect(domain.get("a").draft.text).toBe("");
  });
  it("invalidates review after edits and explicitly resends the newly reviewed draft", async () => {
    const domain = createTaskMessageDomain(); domain.edit("a", "original");
    const api = { sendTaskUserMessage: vi.fn().mockRejectedValueOnce(new Error("Unavailable"))
      .mockResolvedValueOnce(detail("a", [message("a", 1, "edited")])) };
    const first = await domain.send("a", detail("a"), api);
    if (first.kind !== "uncertain") throw new Error("Expected uncertainty");
    const old = domain.review("a", first.attemptId, detail("a"));
    if (old.kind !== "reviewed") throw new Error("Expected review");
    domain.edit("a", "  edited  ");
    expect((await domain.resend("a", { reviewToken: old.review.token, acceptDuplicateRisk: true }, api)).kind).toBe("blocked");
    expect(api.sendTaskUserMessage).toHaveBeenCalledTimes(1);
    const fresh = domain.review("a", first.attemptId, detail("a"));
    if (fresh.kind !== "reviewed") throw new Error("Expected review");
    await domain.resend("a", { reviewToken: fresh.review.token, acceptDuplicateRisk: true }, api);
    expect(api.sendTaskUserMessage.mock.calls).toEqual([["a", "original"], ["a", "edited"]]);
  });
  it("ignores an earlier review completing after a later uncertain attempt", async () => {
    const domain = createTaskMessageDomain(); domain.edit("a", "instruction");
    const api = { sendTaskUserMessage: vi.fn(async () => { throw new Error("Uncertain transport"); }) };
    const first = await domain.send("a", detail("a"), api);
    if (first.kind !== "uncertain") throw new Error("Expected uncertainty");
    const review = domain.review("a", first.attemptId, detail("a"));
    if (review.kind !== "reviewed") throw new Error("Expected review");
    const second = await domain.resend("a", { reviewToken: review.review.token, acceptDuplicateRisk: true }, api);
    expect(domain.review("a", first.attemptId, detail("a", [message("a", 1, "instruction")])))
      .toMatchObject({ kind: "blocked", reason: "stale-attempt" });
    const current = domain.get("a").send;
    expect(current.phase).toBe("uncertain");
    if (current.phase !== "uncertain" || second.kind !== "uncertain") throw new Error("Expected uncertainty");
    expect(current.attempt.id).toBe(second.attemptId);
    expect(current.review).toBeNull();
    expect(domain.get("a").draft.text).toBe("instruction");
  });
  it.each(["   ", "x".repeat(8001)])("retains the original uncertainty when a reviewed resend fails local validation", async invalid => {
    const domain = createTaskMessageDomain(); domain.edit("a", "original");
    const api = { sendTaskUserMessage: vi.fn(async () => { throw new Error("Uncertain"); }) };
    const first = await domain.send("a", detail("a"), api);
    if (first.kind !== "uncertain") throw new Error("Expected uncertainty");
    domain.edit("a", invalid);
    const review = domain.review("a", first.attemptId, detail("a"));
    if (review.kind !== "reviewed") throw new Error("Expected review");
    expect((await domain.resend("a", { reviewToken: review.review.token, acceptDuplicateRisk: true }, api)).kind).toBe("rejected");
    expect(domain.get("a").send).toMatchObject({ phase: "uncertain", attempt: { id: first.attemptId, content: "original" } });
    domain.edit("a", "corrected");
    expect(await domain.send("a", detail("a"), api)).toMatchObject({ kind: "blocked", reason: "review-required" });
    expect(api.sendTaskUserMessage).toHaveBeenCalledOnce();
  });

});

it("accepts an exact saved receipt outside the merged window and never treats another origin as the new send", async () => {
  const old = { ...message("other", 9, "instruction"), historyCursor: "cursor-other" };
  const merged: DesktopTaskDetail = { ...detail("a"), messages: [old], messagesTruncated: true,
    oldestMessageSequence: null, newestMessageSequence: null,
    history: { coverage: "merged", sourceTaskIds: ["a", "other"], availableSourceTaskIds: ["a", "other"],
      version: "a".repeat(64), messageCount: 3, unreadUserMessageCount: 1 } };
  const domain = createTaskMessageDomain(); domain.edit("a", "instruction");
  const receipt = message("a", 1, "instruction");
  const response = { ...merged, task: { ...merged.task, messageCount: 1, unreadUserMessageCount: 1 },
    history: { ...merged.history!, messageCount: 4, unreadUserMessageCount: 2 }, userMessageReceipt: receipt };
  expect(await domain.send("a", merged, { sendTaskUserMessage: vi.fn(async () => response) }))
    .toMatchObject({ kind: "saved", receipt: { taskId: "a", id: receipt.id } });
  const separate = createTaskMessageDomain(); separate.edit("a", "instruction");
  expect(await separate.send("a", merged, { sendTaskUserMessage: vi.fn(async () => merged) }))
    .toMatchObject({ kind: "uncertain", reason: "missing-receipt" });
  expect(separate.get("a").draft.text).toBe("instruction");
});
