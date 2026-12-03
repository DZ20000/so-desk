import { describe, expect, it, vi } from "vitest";
import { accepted, fixture, PRINCIPAL, TARGET } from "./task-continuation-fixture.js";

async function tick(milliseconds = 0): Promise<void> { await vi.advanceTimersByTimeAsync(milliseconds); }

describe("Continuation lifecycle and bounded unsent checks", () => {
  it("rechecks a busy target after bounded backoff and sends once it is idle", async () => {
    vi.useFakeTimers(); const f = await fixture(); await f.bind();
    f.native.sendOnce.mockResolvedValueOnce({ status: "definitelyNotSent", reason: "busy" });
    f.save(); await tick();
    expect(f.status().dispatches[0]).toMatchObject({ status: "definitelyNotSent", reason: "busy", automaticChecks: 1 });
    expect(f.native.sendOnce).toHaveBeenCalledTimes(1);
    await tick(999); expect(f.native.sendOnce).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(f.status().dispatches[0]).toMatchObject({ status: "accepted", automaticChecks: 2 });
    expect(f.native.sendOnce).toHaveBeenCalledTimes(2);
    expect(new Set(f.native.sendOnce.mock.calls.map(([attempt]) => attempt.attemptId)).size).toBe(2);
    expect(new Set(f.native.sendOnce.mock.calls.map(([attempt]) => attempt.userMessageId)).size).toBe(1);
  });

  it("bounds repeated busy/unavailable results and permits an explicit retry only after proof of no send", async () => {
    vi.useFakeTimers(); const f = await fixture(); await f.bind();
    f.native.sendOnce.mockResolvedValue({ status: "definitelyNotSent", reason: "unavailable" });
    const message = f.save(); await tick();
    for (const delay of [1_000, 3_000, 10_000, 30_000, 60_000]) await tick(delay);
    expect(f.native.sendOnce).toHaveBeenCalledTimes(6);
    expect(f.status().dispatches[0]).toMatchObject({ status: "definitelyNotSent", reason: "unavailable", nextCheckAt: null, automaticChecks: 6 });
    await tick(3_600_000); expect(f.native.sendOnce).toHaveBeenCalledTimes(6);
    f.native.sendOnce.mockImplementation(async attempt => accepted(attempt));
    f.worker.retry({ taskId: f.task.id, userMessageId: message.id, expectedGeneration: 1 }); await tick();
    expect(f.status().dispatches[0]?.status).toBe("accepted"); expect(f.native.sendOnce).toHaveBeenCalledTimes(7);
  });

  it("checks human acknowledgement again before a deferred busy retry", async () => {
    vi.useFakeTimers(); const f = await fixture(); await f.bind();
    f.native.sendOnce.mockResolvedValue({ status: "definitelyNotSent", reason: "busy" });
    const message = f.save(); await tick();
    f.registry.heartbeat({ taskId: f.task.id, agentId: "owner", acknowledgeThroughSequence: message.sequence }, PRINCIPAL, "transport-owner");
    await tick(1_000);
    expect(f.native.sendOnce).toHaveBeenCalledTimes(1);
    expect(f.status().dispatches[0]).toMatchObject({ status: "superseded", reason: "user-message-acknowledged", nextCheckAt: null });
  });

  it("holds committed rows in a non-authoritative or stopped runtime and resumes only after activation", async () => {
    vi.useFakeTimers(); let owner = true; const f = await fixture({ authoritative: () => owner }); await f.bind();
    owner = false; f.save(); await tick(60_000);
    expect(f.native.sendOnce).not.toHaveBeenCalled(); expect(f.status().availability).toBe("paused");
    owner = true; f.worker.activate(); await tick(); expect(f.native.sendOnce).toHaveBeenCalledTimes(1);
    f.worker.suspend(); f.save("Saved while stopped."); await tick(60_000); expect(f.native.sendOnce).toHaveBeenCalledTimes(1);
    f.worker.activate(); await tick(); expect(f.native.sendOnce).toHaveBeenCalledTimes(2);
    await f.worker.close(); f.save("Saved after this worker closed."); await tick(60_000); expect(f.native.sendOnce).toHaveBeenCalledTimes(2);
  });

  it("suspends on a denied maintenance check without spinning overdue queue timers", async () => {
    vi.useFakeTimers(); const mayDispatch = vi.fn(async () => false), f = await fixture({ mayDispatch }); await f.bind();
    f.save(); await tick(60_000);
    expect(mayDispatch).toHaveBeenCalledTimes(1); expect(f.native.sendOnce).not.toHaveBeenCalled();
    expect(f.status()).toMatchObject({ availability: "paused", dispatches: [expect.objectContaining({ status: "queued" })] });
    mayDispatch.mockResolvedValue(true); f.worker.activate(); await tick();
    expect(f.status().dispatches[0]?.status).toBe("accepted");
  });

  it("bounds a faulty provider that ignores cancellation and keeps its late outcome uncertain", async () => {
    vi.useFakeTimers(); const f = await fixture(); await f.bind();
    f.native.sendOnce.mockImplementation(() => new Promise(() => undefined));
    f.save(); await tick(); expect(f.status().dispatches[0]?.status).toBe("claimed");
    await tick(60_000);
    expect(f.status().dispatches[0]).toMatchObject({ status: "unknown", transport: null, nextCheckAt: null });
    expect(f.native.sendOnce.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    await f.worker.close(); await tick(60_000); expect(f.native.sendOnce).toHaveBeenCalledTimes(1);
  });


  it("keeps a deferred earlier message ahead of newer messages without blocking another Task", async () => {
    vi.useFakeTimers(); const f = await fixture(); await f.bind();
    f.native.sendOnce.mockResolvedValueOnce({ status: "definitelyNotSent", reason: "busy" });
    const first = f.save("First instruction."); await tick();
    const nextCheck = f.status().dispatches[0]!.nextCheckAt, queue = f.registry.continuationStore().queue;
    const second = f.save("Newer correction.");
    const other = f.registry.createTask({ projectRoot: f.workspace, title: "Independent task", agentId: "other-owner", agentName: "Other" },
      PRINCIPAL, f.workspace, "agent", "other-transport");
    await f.worker.bind({ taskId: other.id, expectedGeneration: 0, target: { ...TARGET, threadId: "independent-thread" } });
    const otherMessage = f.registry.addUserMessage(other.id, "Independent instruction.").messages.at(-1)!;
    await tick();
    expect(f.native.sendOnce.mock.calls.map(([attempt]) => attempt.userMessageId)).toEqual([first.id, otherMessage.id]);
    expect(f.status().dispatches.find(row => row.userMessageId === second.id)).toMatchObject({ status: "queued", attemptCount: 0 });
    expect(queue.due()).toEqual([]); expect(queue.nextCheckAt()).toBe(nextCheck);
    await tick(999); expect(f.native.sendOnce).toHaveBeenCalledTimes(2);
    await tick(2);
    expect(f.native.sendOnce.mock.calls.filter(([attempt]) => attempt.taskId === f.task.id)
      .map(([attempt]) => attempt.userMessageId)).toEqual([first.id, first.id, second.id]);
    expect(f.status().dispatches.every(row => row.status === "accepted")).toBe(true);
    expect(queue.nextCheckAt()).toBeNull();
  });

  it.each(["unknown", "claimed", "exhausted"] as const)("does not let a %s attempt permanently block later user intent", async status => {
    vi.useFakeTimers(); const f = await fixture(); await f.bind(); f.worker.suspend();
    const first = f.save("Earlier instruction."), queue = f.registry.continuationStore().queue;
    let claim = queue.claim(queue.due()[0]!)!;
    expect(claim.message.id).toBe(first.id);
    if (status === "unknown") queue.finish(claim, { status: "unknown", transport: null, attemptId: claim.attemptId, reason: "Uncertain fixture transport." });
    if (status === "exhausted") {
      for (let index = 0; index < 6; index += 1) {
        queue.finish(claim, { status: "definitelyNotSent", reason: "unavailable" });
        if (index < 5) { vi.setSystemTime(new Date(queue.nextCheckAt()!)); claim = queue.claim(queue.due()[0]!)!; }
      }
    }
    expect(queue.nextCheckAt()).toBeNull();
    const second = f.save("New explicit user instruction.");
    expect(queue.due().map(row => row.user_message_id)).toEqual([second.id]);
    f.worker.activate(); await tick();
    expect(f.native.sendOnce.mock.calls.map(([attempt]) => attempt.userMessageId)).toEqual([second.id]);
    expect(f.status().dispatches.find(row => row.userMessageId === first.id)).toMatchObject({
      status: status === "exhausted" ? "definitelyNotSent" : status, nextCheckAt: null,
    });
    expect(f.status().dispatches.find(row => row.userMessageId === second.id)?.status).toBe("accepted");
  });

  it("rechecks the scheduled head inside claim when an older message is explicitly retried after candidate selection", async () => {
    vi.useFakeTimers(); const f = await fixture(); await f.bind(); f.worker.suspend();
    const first = f.save("Older instruction."), queue = f.registry.continuationStore().queue;
    const initial = queue.claim(queue.due()[0]!)!;
    queue.finish(initial, { status: "definitelyNotSent", reason: "interrupted" });
    const second = f.save("Newer instruction."), candidate = queue.due()[0]!;
    expect(candidate.user_message_id).toBe(second.id);
    queue.retry(f.task.id, first.id, 1);
    expect(queue.due().map(row => row.user_message_id)).toEqual([first.id]);
    expect(queue.nextCheckAt()).toBe(new Date().toISOString());
    expect(queue.claim(candidate)).toBeNull();
    expect(f.status().dispatches.find(row => row.userMessageId === second.id)).toMatchObject({ status: "queued", attemptCount: 0 });
    const retried = queue.claim(queue.due()[0]!)!;
    queue.finish(retried, { status: "definitelyNotSent", reason: "interrupted" });
    expect(queue.claim(candidate)?.message.id).toBe(second.id);
    expect(f.native.sendOnce).not.toHaveBeenCalled();
  });

  it("rejects new binding on a passive runtime and never guesses a missing native target", async () => {
    const f = await fixture({ authoritative: () => false });
    await expect(f.worker.bind({ taskId: f.task.id, expectedGeneration: 0, target: TARGET })).rejects.toMatchObject({ code: "POLICY_DENIED" });
    expect(f.native.inspectTarget).not.toHaveBeenCalled(); expect(f.native.sendOnce).not.toHaveBeenCalled();
    expect(f.status()).toMatchObject({ generation: 0, binding: null, aiwebFallbackConfigured: false });
  });
});
