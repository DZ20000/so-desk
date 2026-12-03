import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import type { SendTaskCoordinationMessageResult } from "../../packages/control-plane-contract/src/index.js";
import { createCoordinationMcpFixture, primary, textBlocks } from "./fixtures/task-coordination-mcp.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");

it("delivers published workspace image references through real coordination HTTP without attaching image bytes or new grants", async () => {
  const f = await createCoordinationMcpFixture();
  try {
    const sender = await f.agent("attachment-sender");
    const recipient = await f.agent("attachment-recipient");
    const imagePath = join(sender.task.projectRoot, "shared.png");
    const otherPath = join(sender.task.projectRoot, "different.png");
    const externalPath = join(dirname(sender.task.projectRoot), "external.png");
    await Promise.all([imagePath, otherPath, externalPath].map(path => writeFile(path, PNG)));
    const refs = await f.registry.attachmentStore().prepare(sender.task.id, [imagePath, otherPath, externalPath]);
    const draft = await sender.call("tasks.coordination.send", {
      ...sender.source, targetTaskId: recipient.task.id, content: "Drafts are not grants.",
      attachmentIds: [refs[0]!.id], idempotencyKey: "draft",
    });
    expect(draft.isError).toBe(true);
    await f.registry.addUserMessageWithAttachments({ taskId: sender.task.id, content: "Shared by the local user.",
      attachmentIds: refs.map(ref => ref.id), requestId: randomUUID() });
    const request = { ...sender.source, targetTaskId: recipient.task.id,
      content: "Please inspect the already authorised workspace image.",
      attachmentIds: [refs[0]!.id], deliveryMode: "piggyback", requiresAcknowledgement: false, idempotencyKey: "image" };
    const sent = primary(await sender.call<SendTaskCoordinationMessageResult>("tasks.coordination.send", request));
    expect(sent).toMatchObject({ created: true, message: { attachments: [refs[0]] } });
    const result = await recipient.call("system.info");
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent?.coordinationInbox).toMatchObject({
      advisory: true, taskId: recipient.task.id, pendingCount: 0,
      messages: [{ id: sent.message.id, attachments: [refs[0]] }],
    });
    expect(textBlocks(result)).toContain("SOVEREIGN_TASK_COORDINATION");
    expect(result.content?.some(block => block.type === "image")).toBe(false);
    expect(JSON.stringify(result)).not.toContain(PNG.toString("base64"));

    // Read the source Task's existing opaque grant, with the normal image-tool policy.
    const image = await recipient.call("tasks.attachments.read_image", {
      taskId: refs[0]!.taskId, attachmentId: refs[0]!.id,
    });
    expect(image.isError).not.toBe(true);
    expect(image.content).toContainEqual({ type: "image", mimeType: "image/png", data: PNG.toString("base64") });
    expect(image.structuredContent?.coordinationInbox).toBeUndefined();
    expect(JSON.stringify(image.structuredContent)).not.toContain(PNG.toString("base64"));
    const copiedGrant = await recipient.call("tasks.attachments.read_image", {
      taskId: recipient.task.id, attachmentId: refs[0]!.id,
    });
    expect(copiedGrant.isError).toBe(true);
    expect(copiedGrant.content?.some(block => block.type === "image")).toBe(false);
    const external = await sender.call("tasks.coordination.send", {
      ...request, attachmentIds: [refs[2]!.id], idempotencyKey: "external",
    });
    expect(external.isError).toBe(true);
    expect(primary(await sender.call<SendTaskCoordinationMessageResult>("tasks.coordination.send", request)).created).toBe(false);
    const changed = await sender.call("tasks.coordination.send", { ...request, attachmentIds: [refs[1]!.id] });
    expect(changed.isError).toBe(true);
  } finally { await f.close(); }
}, 30_000);
