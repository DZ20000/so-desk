import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import type {
  DesktopTaskAttachmentReference, DesktopTaskDetail, DesktopTaskUserMessageWithAttachmentsInput,
} from "../../../src/shared.js";
import {
  createBatchTaskSendDomain, createTaskMessageDomain,
  type BatchTaskSendDomain, type BatchTaskSendTarget,
} from "../../../src/renderer/features/tasks/domain/index.js";
import { fixture } from "../../../../../tests/integration/task-registry-fixture.js";
import { batchReceipt, versionedTaskMessageApi } from "./batch-fixtures.js";
import { deferred, detail, message } from "./fixtures.js";

const reference = (taskId = "a"): DesktopTaskAttachmentReference => ({
  id: "local-ref", taskId, name: "original.png", path: "assets/original.png", source: "file", scope: "workspace",
  mediaType: "image/png", sizeBytes: 42, modifiedAt: "2026-01-01T00:00:00.000Z",
});
const target = (taskId: string, baseline = detail(taskId)): BatchTaskSendTarget => ({ taskId, title: "Task " + taskId, baseline });
function setup() {
  let nextId = 0;
  const messages = createTaskMessageDomain();
  const batches = createBatchTaskSendDomain(messages, {
    now: () => 100, requestId: () => "00000000-0000-4000-8000-" + String(++nextId).padStart(12, "0"),
  });
  return { messages, batches };
}
function create(batches: BatchTaskSendDomain, targets = [target("a")], text = "same frozen text"): string {
  const result = batches.create({ text, targets });
  if (result.kind !== "created") throw new Error("Expected a valid batch: " + result.reason);
  return result.batchId;
}
function item(batches: BatchTaskSendDomain, taskId = "a") {
  const found = batches.get().batch?.items.find(value => value.taskId === taskId);
  if (found === undefined) throw new Error("Expected a batch recipient.");
  return found;
}
function reviewToken(batches: BatchTaskSendDomain, batchId: string, taskId: string, fresh = detail(taskId)): string {
  const result = batches.review(batchId, taskId, fresh);
  if (result.kind !== "reviewed") throw new Error("Expected an explicit review.");
  return result.review.token;
}

describe("Bounded text batch orchestration", () => {
  it("requires one to five distinct valid recipients and a valid frozen message before creating state", () => {
    const { batches } = setup();
    const attempts = [
      { targets: [], text: "text", reason: "recipient-count" },
      { targets: Array.from({ length: 6 }, (_, n) => target("t" + n)), text: "text", reason: "recipient-count" },
      { targets: [target("a"), target("a")], text: "text", reason: "duplicate-task" },
      { targets: [target(" ")], text: "text", reason: "invalid-task" },
      { targets: [target("a", detail("b"))], text: "text", reason: "invalid-baseline" },
      { targets: [target("a")], text: "   ", reason: "empty" },
      { targets: [target("a")], text: "x".repeat(8_001), reason: "too-long" },
    ];
    for (const input of attempts) {
      expect(batches.create(input)).toEqual({ kind: "rejected", reason: input.reason });
      expect(batches.get().batch).toBeNull();
    }
    const five = Array.from({ length: 5 }, (_, n) => target("t" + n));
    const id = create(batches, five);
    expect(new Set(batches.get().batch!.items.map(value => value.requestId)).size).toBe(5);
    expect(batches.create({ targets: [target("z")], text: "later" })).toEqual({ kind: "rejected", reason: "existing-batch" });
    expect(batches.clear(id)).toBe(true);
  });

  it("freezes text, targets and baselines without sending on create, edit or route subscriptions", async () => {
    const { batches } = setup(), api = versionedTaskMessageApi();
    const baseline = detail("a"), recipient = { taskId: "a", title: "Original title", baseline };
    const id = create(batches, [recipient], "  frozen text  ");
    const stop = batches.subscribe(vi.fn()); stop();
    batches.subscribe(vi.fn())();
    batches.editDraft({ text: "another draft", taskIds: ["b"] });
    recipient.title = "Changed title";
    Object.assign(baseline, detail("a", [message("a", 10, "later history")]));
    expect(api.sendTaskUserMessageWithAttachments).not.toHaveBeenCalled();
    expect(batches.get().batch).toMatchObject({
      id, content: "frozen text", createdAt: 100, started: false,
      items: [{ taskId: "a", title: "Original title", phase: "pending" }],
    });
    expect(Object.isFrozen(batches.get().batch!.items[0])).toBe(true);
    await batches.start(id, api);
    expect(item(batches).phase).toBe("saved");
    expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledExactlyOnceWith({
      taskId: "a", content: "frozen text", attachmentIds: [], requestId: item(batches).requestId,
    });
    expect(batches.get().draft).toEqual({ text: "another draft", taskIds: ["b"] });
  });

  it("shares in-flight task locks, preserves ordinary text and refs, and never dispatches twice after navigation", async () => {
    const { messages, batches } = setup(), pending = new Map(["a", "b"].map(id => [id, deferred<DesktopTaskDetail>()]));
    const api = {
      ...versionedTaskMessageApi(input => pending.get(input.taskId)!.promise),
      chooseTaskAttachments: vi.fn(async () => ({ kind: "files" as const, attachments: [reference()] })),
    };
    messages.edit("a", "ordinary A draft");
    await messages.prepareAttachments("a", "choose", api);
    messages.edit("b", "ordinary B draft");
    const aDraft = messages.get("a").draft;
    const id = create(batches, [target("a"), target("b")]);
    const observer = batches.subscribe(() => { throw new Error("Closed view"); });
    const onResult = vi.fn(() => { throw new Error("Refresh failed"); });
    const first = batches.start(id, api, onResult);
    const second = batches.start(id, api, onResult);
    observer();
    expect(batches.clear(id)).toBe(false);
    expect(await messages.send("a", detail("a"), api)).toMatchObject({ kind: "blocked", reason: "sending" });
    await messages.prepareAttachments("a", "choose", api);
    expect(api.chooseTaskAttachments).toHaveBeenCalledOnce();
    messages.edit("b", "ordinary B edited during send");
    await vi.waitFor(() => expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledTimes(2));
    for (const [input] of api.sendTaskUserMessageWithAttachments.mock.calls) pending.get(input.taskId)!.resolve(batchReceipt(input));
    await Promise.all([first, second]);
    await batches.start(id, api, onResult);
    expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledTimes(2);
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
    expect(api.inspectTaskAttachments).not.toHaveBeenCalled();
    expect(onResult).toHaveBeenCalledTimes(2);
    expect(batches.get().batch!.items.every(value => value.phase === "saved")).toBe(true);
    expect(messages.get("a").draft).toEqual(aDraft);
    expect(messages.get("b").draft.text).toBe("ordinary B edited during send");
    expect(batches.clear(id)).toBe(true);
  });

  it("keeps partial success and retries only an explicitly reviewed uncertain task with its original identity", async () => {
    const { messages, batches } = setup(), api = versionedTaskMessageApi();
    api.sendTaskUserMessageWithAttachments.mockImplementationOnce(async input => batchReceipt(input));
    api.sendTaskUserMessageWithAttachments.mockRejectedValueOnce(new Error("Reply lost"));
    const id = create(batches, [target("a"), target("b")]);
    await batches.start(id, api);
    expect(batches.get().batch!.items.map(value => value.phase)).toEqual(["saved", "uncertain"]);
    expect(batches.clear(id)).toBe(false);
    expect(await batches.retry(id, "a", detail("a"), api)).toMatchObject({ kind: "blocked", reason: "already-saved" });
    expect(await batches.retry(id, "b", detail("b"), api)).toMatchObject({ kind: "blocked", reason: "review-required" });
    const other = detail("b", [message("b", 2, "same frozen text", { requestId: "some-other-request", attachments: [] })]);
    const token = reviewToken(batches, id, "b", other);
    const failed = messages.get("b").send;
    if (failed.phase !== "uncertain") throw new Error("Expected uncertain task.");
    expect(messages.review("b", failed.attempt.id, other)).toMatchObject({ kind: "blocked", reason: "batch-owned" });
    expect(await messages.resend("b", { reviewToken: token, acceptDuplicateRisk: true }, api))
      .toMatchObject({ kind: "blocked", reason: "batch-owned" });
    expect(await batches.retry(id, "b", other, api, { reviewToken: "stale" })).toMatchObject({ kind: "blocked", reason: "stale-review" });
    messages.edit("b", "keep this ordinary draft");
    batches.editDraft({ text: "next batch text", taskIds: ["a"] });
    expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledTimes(2);
    expect(await batches.retry(id, "b", other, api, { reviewToken: token })).toMatchObject({ kind: "saved" });
    const calls = api.sendTaskUserMessageWithAttachments.mock.calls.map(([input]) => input);
    expect(calls.map(input => input.taskId)).toEqual(["a", "b", "b"]);
    expect(calls[2]).toEqual(calls[1]);
    expect(messages.get("b").draft.text).toBe("keep this ordinary draft");
    expect(batches.get().draft.text).toBe("next batch text");
    expect(batches.get().batch!.items.map(value => value.phase)).toEqual(["saved", "saved"]);
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
  });

  it("fails closed on hosts without request identity and requires explicit retry after the host becomes ready", async () => {
    const { messages, batches } = setup(), oldHost = { sendTaskUserMessage: vi.fn() };
    messages.edit("a", "ordinary draft");
    const id = create(batches), requestId = item(batches).requestId;
    await batches.start(id, oldHost);
    expect(item(batches)).toMatchObject({ phase: "failed", error: "request-identity-unsupported", requestId });
    await batches.start(id, oldHost);
    expect(oldHost.sendTaskUserMessage).not.toHaveBeenCalled();
    const newHost = versionedTaskMessageApi();
    expect(await batches.retry(id, "a", detail("a"), newHost)).toMatchObject({ kind: "saved" });
    expect(newHost.sendTaskUserMessageWithAttachments).toHaveBeenCalledExactlyOnceWith({
      taskId: "a", content: "same frozen text", attachmentIds: [], requestId,
    });
    expect(messages.get("a").draft.text).toBe("ordinary draft");
  });

  it("does not steal a task while an ordinary attachment picker holds its lock", async () => {
    const { messages, batches } = setup(), selected = deferred<{ kind: "files"; attachments: readonly DesktopTaskAttachmentReference[] }>();
    const api = { ...versionedTaskMessageApi(), chooseTaskAttachments: vi.fn(() => selected.promise) };
    const preparing = messages.prepareAttachments("a", "choose", api);
    const id = create(batches);
    await batches.start(id, api);
    expect(item(batches)).toMatchObject({ phase: "blocked", error: "attachments-preparing" });
    expect(api.sendTaskUserMessageWithAttachments).not.toHaveBeenCalled();
    selected.resolve({ kind: "files", attachments: [reference()] }); await preparing;
    expect(await batches.retry(id, "a", detail("a"), api)).toMatchObject({ kind: "saved" });
    expect(messages.get("a").draft.attachments).toEqual([reference()]);
  });

  it("does not take over an ordinary send or its subsequent unresolved result", async () => {
    const { messages, batches } = setup(), pending = deferred<DesktopTaskDetail>(), api = versionedTaskMessageApi();
    api.sendTaskUserMessageWithAttachments.mockImplementationOnce(() => pending.promise);
    messages.edit("a", "ordinary");
    const normal = messages.send("a", detail("a"), api);
    const id = create(batches);
    await batches.start(id, api);
    expect(item(batches)).toMatchObject({ phase: "blocked", error: "sending" });
    await vi.waitFor(() => expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledOnce());
    expect(api.sendTaskUserMessageWithAttachments.mock.calls[0]![0]).toEqual({
      taskId: "a", content: "ordinary", attachmentIds: [], requestId: expect.any(String),
    });
    pending.reject(new Error("Unknown ordinary send")); await normal;
    expect(await batches.retry(id, "a", detail("a"), api)).toMatchObject({ kind: "blocked", reason: "batch-owned" });
    expect(messages.get("a").send).toMatchObject({ phase: "uncertain", attempt: { batchId: null, content: "ordinary" } });
    expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledOnce();
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
  });

  it.each(["foreign-task", "content", "request", "references"] as const)(
    "does not accept a %s receipt as proof of a batch send",
    async mismatch => {
      const { batches } = setup(), api = versionedTaskMessageApi();
      api.sendTaskUserMessageWithAttachments.mockImplementationOnce(async input => {
        if (mismatch === "foreign-task") return detail("b", [message("b", 1, input.content, { requestId: input.requestId })]);
        return detail(input.taskId, [message(input.taskId, 1, mismatch === "content" ? "different" : input.content, {
          requestId: mismatch === "request" ? "wrong-request" : input.requestId,
          attachments: mismatch === "references" ? [reference()] : [],
        })]);
      });
      const id = create(batches);
      await batches.start(id, api);
      expect(item(batches).phase).toBe("uncertain");
      expect(batches.clear(id)).toBe(false);
      expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledOnce();
      expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
    },
  );

  it("recovers a committed exact request from fresh history without another write", async () => {
    const { messages, batches } = setup(), api = versionedTaskMessageApi();
    messages.edit("a", "ordinary preserved");
    api.sendTaskUserMessageWithAttachments.mockRejectedValueOnce(new Error("Reply lost"));
    const id = create(batches); await batches.start(id, api);
    const input = api.sendTaskUserMessageWithAttachments.mock.calls[0]![0];
    expect(batches.review(id, "a", batchReceipt(input))).toMatchObject({ kind: "saved", receipt: { requestId: input.requestId } });
    expect(item(batches).phase).toBe("saved");
    expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledOnce();
    expect(messages.get("a").draft.text).toBe("ordinary preserved");
    expect(await batches.retry(id, "a", batchReceipt(input), api)).toMatchObject({ kind: "blocked", reason: "already-saved" });
  });

  it("invalidates review permission for malformed history and preserves uncertainty on failed capability preflight", async () => {
    const { batches } = setup(), api = versionedTaskMessageApi();
    api.sendTaskUserMessageWithAttachments.mockRejectedValueOnce(new Error("Unknown save"));
    const id = create(batches); await batches.start(id, api);
    const token = reviewToken(batches, id, "a");
    const oldHost = { sendTaskUserMessage: vi.fn() };
    expect(await batches.retry(id, "a", detail("a"), oldHost, { reviewToken: token }))
      .toMatchObject({ kind: "rejected", reason: "request-identity-unsupported" });
    expect(item(batches)).toMatchObject({ phase: "uncertain", reviewToken: token });
    expect(batches.review(id, "a", detail("foreign"))).toMatchObject({ kind: "rejected", reason: "invalid-history" });
    expect(item(batches)).toMatchObject({ phase: "uncertain", reviewToken: null });
    expect(await batches.retry(id, "a", detail("a"), api, { reviewToken: token })).toMatchObject({ kind: "blocked", reason: "review-required" });
    expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledOnce();
    expect(oldHost.sendTaskUserMessage).not.toHaveBeenCalled();
  });

  it("ignores stale batch actions after a completed batch is cleared", async () => {
    const { batches } = setup(), api = versionedTaskMessageApi();
    const first = create(batches); await batches.start(first, api);
    expect(batches.clear(first)).toBe(true);
    const second = create(batches, [target("b")], "next");
    expect(second).not.toBe(first);
    expect(await batches.retry(first, "a", detail("a"), api)).toMatchObject({ kind: "blocked", reason: "stale-attempt" });
    expect(batches.review(first, "a", detail("a"))).toMatchObject({ kind: "blocked", reason: "stale-attempt" });
    expect(batches.get().batch).toMatchObject({ id: second, started: false });
    expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledOnce();
  });
});

describe("Batch recovery with the real isolated task request ledger", () => {
  async function registrySetup() {
    const f = await fixture();
    const task = f.registry.createTask({ title: "Batch ledger", agentId: "batch-test" }, "batch-principal", f.workspace);
    const { messages, batches } = setup();
    let first = true;
    const api = versionedTaskMessageApi(async input => {
      const receipt = await f.registry.addUserMessageWithAttachments(input);
      if (first) { first = false; throw new Error("Committed response was lost"); }
      return receipt;
    });
    const id = create(batches, [target(task.id, f.registry.detail(task.id))]);
    await batches.start(id, api);
    return { ...f, task, messages, batches, api, id };
  }

  it("uses the same durable request and original baseline when the saved receipt is outside the fresh window", async () => {
    const f = await registrySetup(), taskId = f.task.id;
    f.registry.addUserMessage(taskId, "later unrelated message");
    const fresh = f.registry.detail(taskId, 1);
    expect(fresh.messages.map(value => value.content)).toEqual(["later unrelated message"]);
    const token = reviewToken(f.batches, f.id, taskId, fresh);
    expect(await f.batches.retry(f.id, taskId, fresh, f.api, { reviewToken: token })).toMatchObject({ kind: "saved" });
    const calls = f.api.sendTaskUserMessageWithAttachments.mock.calls.map(([input]) => input);
    expect(calls).toHaveLength(2); expect(calls[1]).toEqual(calls[0]);
    const users = f.registry.listMessages({ taskId }).filter(value => value.role === "user");
    expect(users.map(value => value.content)).toEqual(["same frozen text", "later unrelated message"]);
    expect(f.api.sendTaskUserMessage).not.toHaveBeenCalled();
    expect(item(f.batches, taskId).phase).toBe("saved");
  });

  it("does not create a replacement request when retention has removed the saved receipt", async () => {
    const f = await registrySetup(), taskId = f.task.id, requestId = item(f.batches, taskId).requestId;
    f.messages.edit(taskId, "ordinary draft survives");
    const db = new DatabaseSync(f.databasePath);
    try {
      db.exec("PRAGMA foreign_keys = ON");
      db.prepare("DELETE FROM task_messages WHERE task_id = ? AND request_id = ?").run(taskId, requestId);
    } finally { db.close(); }
    const fresh = f.registry.detail(taskId);
    const token = reviewToken(f.batches, f.id, taskId, fresh);
    expect(await f.batches.retry(f.id, taskId, fresh, f.api, { reviewToken: token }))
      .toMatchObject({ kind: "uncertain", reason: "transport" });
    expect(f.registry.listMessages({ taskId }).filter(value => value.role === "user")).toHaveLength(0);
    const calls = f.api.sendTaskUserMessageWithAttachments.mock.calls.map(([input]) => input);
    expect(calls).toHaveLength(2); expect(calls[1]).toEqual(calls[0]);
    expect(item(f.batches, taskId)).toMatchObject({ phase: "uncertain", requestId });
    expect(item(f.batches, taskId).error).toContain("already saved");
    expect(f.batches.clear(f.id)).toBe(false);
    expect(f.messages.get(taskId).draft.text).toBe("ordinary draft survives");
    expect(f.api.sendTaskUserMessage).not.toHaveBeenCalled();
  });
});
