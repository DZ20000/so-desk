import { describe, expect, it, vi } from "vitest";
import type { DesktopTaskDetail, DesktopTaskUserMessageWithAttachmentsInput } from "../../../src/shared.js";
import { createTaskMessageDomain } from "../../../src/renderer/features/tasks/domain/index.js";
import { deferred, detail, message } from "./fixtures.js";

const taskId = "shared-window-task";
const firstId = "10000000-0000-4000-8000-000000000001";
const secondId = "10000000-0000-4000-8000-000000000002";
function apiWithIdentity(send: (input: DesktopTaskUserMessageWithAttachmentsInput) => Promise<DesktopTaskDetail>) {
  return {
    sendTaskUserMessage: vi.fn(async () => detail(taskId)),
    getTaskAttachmentCapabilities: vi.fn(async () => ({
      schemaVersion: "scr.task-attachments/v1" as const, maxAttachments: 8, maxClipboardImageBytes: 6 * 1024 * 1024,
    })),
    inspectTaskAttachments: vi.fn(async () => []),
    sendTaskUserMessageWithAttachments: vi.fn(send),
  };
}

describe("Independent renderer send receipts", () => {
  it("distinguishes identical text in two windows even when both replies contain both messages", async () => {
    const left = createTaskMessageDomain({ requestId: () => firstId });
    const right = createTaskMessageDomain({ requestId: () => secondId });
    const a = deferred<DesktopTaskDetail>(), b = deferred<DesktopTaskDetail>();
    const api = apiWithIdentity(input => input.requestId === firstId ? a.promise : b.promise);
    left.edit(taskId, "same text"); right.edit(taskId, "same text");
    const leftSend = left.send(taskId, detail(taskId), api);
    const rightSend = right.send(taskId, detail(taskId), api);
    const stored = detail(taskId, [
      message(taskId, 1, "same text", { requestId: firstId, attachments: [] }),
      message(taskId, 2, "same text", { requestId: secondId, attachments: [] }),
    ]);
    right.edit(taskId, "next right draft");
    b.resolve(stored); a.resolve(stored);
    expect(await rightSend).toMatchObject({ kind: "saved", receipt: { requestId: secondId, sequence: 2 } });
    expect(await leftSend).toMatchObject({ kind: "saved", receipt: { requestId: firstId, sequence: 1 } });
    expect(left.get(taskId).draft.text).toBe("");
    expect(right.get(taskId).draft.text).toBe("next right draft");
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
    expect(api.sendTaskUserMessageWithAttachments.mock.calls.map(([input]) => input.requestId)).toEqual([firstId, secondId]);
    expect(api.sendTaskUserMessageWithAttachments.mock.calls.every(([input]) => input.attachmentIds.length === 0)).toBe(true);
  });

  it("reconciles a lost response only to that window's request, without resending", async () => {
    const left = createTaskMessageDomain({ requestId: () => firstId });
    const right = createTaskMessageDomain({ requestId: () => secondId });
    const stored = detail(taskId, [
      message(taskId, 1, "same text", { requestId: firstId }),
      message(taskId, 2, "same text", { requestId: secondId }),
    ]);
    const api = apiWithIdentity(async input => {
      if (input.requestId === firstId) throw new Error("Response lost after commit");
      return stored;
    });
    left.edit(taskId, "same text"); right.edit(taskId, "same text");
    const [a, b] = await Promise.all([left.send(taskId, detail(taskId), api), right.send(taskId, detail(taskId), api)]);
    expect(b.kind).toBe("saved");
    if (a.kind !== "uncertain") throw new Error("Expected uncertainty");
    const review = left.review(taskId, a.attemptId, stored);
    expect(review).toMatchObject({ kind: "reviewed", review: { candidates: [{ requestId: firstId }] } });
    expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledTimes(2);
    expect(left.get(taskId).draft.text).toBe("same text");
  });

  it("keeps the legacy text API working when the older bridge has no identity endpoint", async () => {
    const domain = createTaskMessageDomain();
    const api = { sendTaskUserMessage: vi.fn(async (_id: string, content: string) => detail(taskId, [message(taskId, 1, content)])) };
    domain.edit(taskId, "legacy");
    expect(await domain.send(taskId, detail(taskId), api)).toMatchObject({ kind: "saved" });
    expect(api.sendTaskUserMessage).toHaveBeenCalledExactlyOnceWith(taskId, "legacy");
  });

  it("retains the draft and makes no write when an advertised identity capability cannot be verified", async () => {
    const domain = createTaskMessageDomain({ requestId: () => firstId });
    const api = apiWithIdentity(async () => detail(taskId));
    api.getTaskAttachmentCapabilities.mockRejectedValueOnce(new Error("Unavailable"));
    domain.edit(taskId, "keep this draft");
    expect(await domain.send(taskId, detail(taskId), api)).toMatchObject({ kind: "rejected", reason: "request-identity-unsupported" });
    expect(domain.get(taskId).draft.text).toBe("keep this draft");
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
    expect(api.sendTaskUserMessageWithAttachments).not.toHaveBeenCalled();
  });
});
