import { describe, expect, it, vi } from "vitest";
import type {
  DesktopTaskAttachmentInspection, DesktopTaskAttachmentReference, DesktopTaskDetail,
  DesktopTaskUserMessageWithAttachmentsInput,
} from "../../../src/shared.js";
import { createTaskMessageDomain } from "../../../src/renderer/features/tasks/domain/index.js";
import { taskAttachmentReferences } from "../../../src/renderer/features/tasks/domain/attachments.js";
import { deferred, detail, message } from "./fixtures.js";

const reference = (id = "ref-a", taskId = "a", source: DesktopTaskAttachmentReference["source"] = "file"): DesktopTaskAttachmentReference => ({
  id, taskId, name: id + ".png", path: "assets/" + id + ".png", source, scope: "workspace",
  mediaType: "image/png", sizeBytes: 42, modifiedAt: "2026-01-01T00:00:00.000Z",
});
function apiFor(references: readonly DesktopTaskAttachmentReference[]) {
  return {
    getTaskAttachmentCapabilities: vi.fn(async () => ({ schemaVersion: "scr.task-attachments/v1" as const, maxAttachments: 8, maxClipboardImageBytes: 6 * 1024 * 1024 })),
    chooseTaskAttachments: vi.fn(async () => ({ kind: "files" as const, attachments: references })),
    pasteTaskAttachments: vi.fn(async () => ({ kind: "clipboard-image" as const, attachments: references })),
    inspectTaskAttachments: vi.fn(async (_taskId: string, ids: readonly string[]): Promise<readonly DesktopTaskAttachmentInspection[]> =>
      references.filter(ref => ids.includes(ref.id)).map(ref => ({ reference: ref, state: "available" }))),
    sendTaskUserMessage: vi.fn(async (taskId: string, content: string) => detail(taskId, [message(taskId, 1, content)])),
    sendTaskUserMessageWithAttachments: vi.fn(async (input: DesktopTaskUserMessageWithAttachmentsInput) =>
      detail(input.taskId, [message(input.taskId, 1, input.content, {
        attachments: input.attachmentIds.map(id => references.find(ref => ref.id === id)!),
        requestId: input.requestId,
      })])),
  };
}

describe("Task attachment drafts and exact send identity", () => {
  it("saves an attachment-only message with ordered opaque ids and a fresh request identity", async () => {
    const refs = [reference("first"), reference("second")], api = apiFor(refs);
    const domain = createTaskMessageDomain({ requestId: () => "request-one" });
    await domain.prepareAttachments("a", "choose", api);
    expect(domain.get("a").draft.attachments).toEqual(refs);
    const result = await domain.send("a", detail("a"), api);
    expect(result.kind).toBe("saved");
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
    expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledExactlyOnceWith({
      taskId: "a", content: "", attachmentIds: ["first", "second"], requestId: "request-one",
    });
    expect(domain.get("a").draft.attachments).toEqual([]);
    expect(domain.get("a").send).toMatchObject({ phase: "saved", receipt: { acknowledgedAt: null } });
  });

  it("never accepts same text with different references or a different request as the saved receipt", async () => {
    for (const mismatch of ["references", "request"] as const) {
      const refs = [reference()], api = apiFor(refs), domain = createTaskMessageDomain({ requestId: () => "expected-request" });
      await domain.prepareAttachments("a", "choose", api); domain.edit("a", "same text");
      api.sendTaskUserMessageWithAttachments.mockResolvedValueOnce(detail("a", [message("a", 1, "same text", {
        attachments: mismatch === "references" ? [reference("other-ref")] : refs,
        requestId: mismatch === "request" ? "other-request" : "expected-request",
      })]));
      expect(await domain.send("a", detail("a"), api)).toMatchObject({ kind: "uncertain", reason: "missing-receipt" });
      expect(domain.get("a").draft.attachments).toEqual(refs);
      expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledOnce();
    }
  });

  it("does not match an attached history message to a legacy text-only send", async () => {
    const api = apiFor([reference()]), domain = createTaskMessageDomain(); domain.edit("a", "same");
    api.sendTaskUserMessage.mockResolvedValueOnce(detail("a", [message("a", 1, "same", { attachments: [reference()] })]));
    expect(await domain.send("a", detail("a"), { sendTaskUserMessage: api.sendTaskUserMessage })).toMatchObject({ kind: "uncertain", reason: "missing-receipt" });
  });

  it("blocks the whole message on an older host and leaves text and refs in the draft", async () => {
    const api = apiFor([reference()]), domain = createTaskMessageDomain();
    await domain.prepareAttachments("a", "choose", api); domain.edit("a", "do not silently send this alone");
    const oldHost = { sendTaskUserMessage: vi.fn() };
    expect(await domain.send("a", detail("a"), oldHost)).toMatchObject({ kind: "rejected", reason: "attachments-unsupported" });
    expect(oldHost.sendTaskUserMessage).not.toHaveBeenCalled();
    expect(domain.get("a").draft.attachments).toHaveLength(1);
    expect(domain.get("a").draft.text).toBe("do not silently send this alone");
  });

  it("preserves the frozen attempt while draft edits happen during an asynchronous preflight", async () => {
    const ref = reference(), api = apiFor([ref]), domain = createTaskMessageDomain({ requestId: () => "frozen" });
    await domain.prepareAttachments("a", "choose", api); domain.edit("a", "original");
    const inspected = deferred<readonly DesktopTaskAttachmentInspection[]>();
    api.inspectTaskAttachments.mockImplementationOnce(() => inspected.promise);
    const pending = domain.send("a", detail("a"), api);
    expect(await domain.send("a", detail("a"), api)).toMatchObject({ kind: "blocked", reason: "sending" });
    domain.edit("a", "next draft"); domain.removeAttachment("a", ref.id);
    inspected.resolve([{ reference: ref, state: "available" }]);
    expect((await pending).kind).toBe("saved");
    expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledExactlyOnceWith({
      taskId: "a", content: "original", attachmentIds: ["ref-a"], requestId: "frozen",
    });
    expect(domain.get("a").draft).toMatchObject({ text: "next draft", attachments: [] });
  });

  it.each(["missing", "changed", "denied"] as const)("does not dispatch an unavailable %s reference", async state => {
    const ref = reference(), api = apiFor([ref]), domain = createTaskMessageDomain();
    await domain.prepareAttachments("a", "choose", api);
    api.inspectTaskAttachments.mockResolvedValueOnce([{ reference: ref, state }]);
    expect(await domain.send("a", detail("a"), api)).toMatchObject({ kind: "rejected", reason: "attachments-unavailable" });
    expect(domain.get("a").attachmentInspections).toEqual([{ reference: ref, state }]);
    expect(domain.get("a").draft.attachments).toEqual([ref]);
    expect(api.sendTaskUserMessageWithAttachments).not.toHaveBeenCalled();
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
  });

  it("holds a per-task preparation lock across route subscriptions and rejects foreign refs", async () => {
    const refs = deferred<{ kind: "files"; attachments: readonly DesktopTaskAttachmentReference[] }>();
    const api = apiFor([]); api.chooseTaskAttachments.mockImplementationOnce(() => refs.promise);
    const domain = createTaskMessageDomain(); domain.edit("a", "text");
    const preparing = domain.prepareAttachments("a", "choose", api);
    const stop = domain.subscribe("a", vi.fn()); stop();
    expect(await domain.send("a", detail("a"), api)).toMatchObject({ kind: "blocked", reason: "attachments-preparing" });
    refs.resolve({ kind: "files", attachments: [reference("foreign", "b")] }); await preparing;
    expect(domain.get("a").attachmentError).toBe("invalid");
    expect(domain.get("a").draft.attachments).toEqual([]);
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
  });

  it("distinguishes copied file references from a locally saved clipboard image", async () => {
    const file = reference(), image = reference("saved-image", "a", "clipboard-image"), domain = createTaskMessageDomain();
    await domain.prepareAttachments("a", "choose", apiFor([file]));
    await domain.prepareAttachments("a", "paste", apiFor([image]));
    expect(domain.get("a").draft.attachments.map(ref => ref.source)).toEqual(["file", "clipboard-image"]);
    expect(domain.get("a").draft.attachments.map(ref => ref.path)).toEqual([file.path, image.path]);
    expect(() => taskAttachmentReferences("a", [file, file])).toThrow();
  });

  it("invalidates uncertain reviews on reference changes and only resends after explicit review", async () => {
    const original = reference(), replacement = reference("replacement"), api = apiFor([original, replacement]);
    api.chooseTaskAttachments.mockResolvedValueOnce({ kind: "files", attachments: [original] });
    let request = 0; const domain = createTaskMessageDomain({ requestId: () => "request-" + ++request });
    await domain.prepareAttachments("a", "choose", api); domain.edit("a", "same text");
    api.sendTaskUserMessageWithAttachments.mockRejectedValueOnce(new Error("Committed reply was lost"));
    const first = await domain.send("a", detail("a"), api); if (first.kind !== "uncertain") throw new Error("Expected uncertainty");
    const stored = message("a", 1, "same text", { attachments: [original], requestId: "request-1" });
    const other = message("a", 2, "same text", { attachments: [replacement], requestId: "other" });
    const review = domain.review("a", first.attemptId, detail("a", [stored, other]));
    if (review.kind !== "reviewed") throw new Error("Expected review");
    expect(review.review.candidates).toEqual([stored]);
    domain.removeAttachment("a", original.id);
    api.chooseTaskAttachments.mockResolvedValueOnce({ kind: "files", attachments: [replacement] });
    await domain.prepareAttachments("a", "choose", api);
    expect((await domain.resend("a", { reviewToken: review.review.token, acceptDuplicateRisk: true }, api)).kind).toBe("blocked");
    const fresh = domain.review("a", first.attemptId, detail("a", [stored, other]));
    if (fresh.kind !== "reviewed") throw new Error("Expected review");
    api.sendTaskUserMessageWithAttachments.mockImplementationOnce(async input =>
      detail("a", [stored, other, message("a", 3, input.content, { attachments: [replacement], requestId: input.requestId })]));
    expect((await domain.resend("a", { reviewToken: fresh.review.token, acceptDuplicateRisk: true }, api)).kind).toBe("saved");
    expect(api.sendTaskUserMessageWithAttachments).toHaveBeenLastCalledWith({
      taskId: "a", content: "same text", attachmentIds: ["replacement"], requestId: "request-2",
    });
  });

  it("keeps the earlier uncertain attempt when a reviewed resend cannot pass preflight", async () => {
    const ref = reference(), api = apiFor([ref]), domain = createTaskMessageDomain();
    await domain.prepareAttachments("a", "choose", api);
    api.sendTaskUserMessageWithAttachments.mockRejectedValueOnce(new Error("Unknown result"));
    const first = await domain.send("a", detail("a"), api); if (first.kind !== "uncertain") throw new Error("Expected uncertainty");
    const review = domain.review("a", first.attemptId, detail("a")); if (review.kind !== "reviewed") throw new Error("Expected review");
    api.inspectTaskAttachments.mockResolvedValueOnce([{ reference: ref, state: "missing" }]);
    expect((await domain.resend("a", { reviewToken: review.review.token, acceptDuplicateRisk: true }, api)).kind).toBe("rejected");
    expect(domain.get("a").send).toMatchObject({ phase: "uncertain", attempt: { id: first.attemptId } });
    expect(api.sendTaskUserMessageWithAttachments).toHaveBeenCalledOnce();
  });
});
