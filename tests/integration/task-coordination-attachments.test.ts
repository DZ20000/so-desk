import { randomUUID } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { DesktopTaskSummary } from "../../packages/control-plane-contract/src/index.js";
import { createTaskGatewayToolDefinitions } from "../../packages/control-plane/src/task-gateway-integration.js";
import { context, database, fixture, input, openRegistry, PRINCIPAL, task, type Fixture } from "./task-coordination-piggyback-fixture.js";

async function publish(f: Fixture, owner: DesktopTaskSummary, paths: readonly string[]) {
  const refs = await f.registry.attachmentStore().prepare(owner.id, paths);
  await f.registry.addUserMessageWithAttachments({ taskId: owner.id, content: "Local user shared these files.",
    attachmentIds: refs.map(ref => ref.id), requestId: randomUUID() });
  return refs;
}
const mailbox = (target: DesktopTaskSummary) => ({
  taskId: target.id, sessionId: "mailbox-" + target.agent.id, agentId: target.agent.id!,
});

describe("published file references in the existing coordination channel", () => {
  it("preserves recognisable metadata through send, inbox, outbox, thread and restart without a new grant", async () => {
    const f = await fixture(), sender = task(f, "sender"), recipient = task(f, "recipient");
    const path = join(f.workspace, "notes.txt");
    await writeFile(path, "Approved workspace file 中文");
    const refs = await publish(f, sender, [path]);
    const store = f.registry.coordinationStore();
    const request = input(sender, recipient, { attachmentIds: [refs[0]!.id] });
    const sent = store.send(request, context(f, "transport-sender"));
    expect(sent.message.attachments).toEqual(refs);
    expect(sent.message.attachments?.[0]).toMatchObject({ taskId: sender.id, name: "notes.txt", scope: "workspace", path });
    expect(store.inbox(mailbox(recipient), context(f, "transport-recipient")).messages[0]?.attachments).toEqual(refs);
    expect(store.outbox(mailbox(sender), context(f, "transport-sender")).messages[0]?.attachments).toEqual(refs);
    expect(store.thread({ ...mailbox(recipient), correlationId: sent.message.correlationId },
      context(f, "transport-recipient")).messages[0]?.attachments).toEqual(refs);
    await expect(f.registry.attachmentStore().readText(sender.id, refs[0]!.id, PRINCIPAL))
      .resolves.toMatchObject({ content: "Approved workspace file 中文" });
    // The existing grant stays on the source Task; no copied recipient grant exists.
    await expect(f.registry.attachmentStore().readText(recipient.id, refs[0]!.id, PRINCIPAL))
      .rejects.toMatchObject({ code: "ATTACHMENT_NOT_FOUND" });
    f.registry.close();
    const reopened = openRegistry(f.databasePath);
    expect(reopened.coordinationStore().send(request, context(f, "transport-sender"))).toMatchObject({
      created: false, message: { id: sent.message.id, attachments: refs },
    });
  });

  it("keeps old absent/empty hashes while distinguishing changed or reordered attachment IDs", async () => {
    const f = await fixture(), sender = task(f, "sender"), recipient = task(f, "recipient");
    const paths = [join(f.workspace, "first.txt"), join(f.workspace, "second.txt")];
    await Promise.all(paths.map((path, index) => writeFile(path, "file-" + index)));
    const refs = await publish(f, sender, paths);
    const store = f.registry.coordinationStore(), ctx = context(f, "transport-sender");
    const plain = input(sender, recipient, { idempotencyKey: "plain" });
    expect(store.send(plain, ctx).message.attachments).toBeUndefined();
    expect(store.send({ ...plain, attachmentIds: [] }, ctx).created).toBe(false);
    const request = input(sender, recipient, { attachmentIds: refs.map(ref => ref.id), idempotencyKey: "with-files" });
    expect(store.send(request, ctx).created).toBe(true);
    expect(store.send(request, ctx).created).toBe(false);
    expect(() => store.send({ ...request, attachmentIds: [refs[1]!.id] }, ctx))
      .toThrow(/idempotency key/u);
    expect(() => store.send({ ...request, attachmentIds: refs.map(ref => ref.id).reverse() }, ctx))
      .toThrow(/idempotency key/u);
    expect(store.outbox(mailbox(sender), ctx).messages).toHaveLength(2);
  });

  it("rejects unpublished, unknown, cross-Task, duplicate and excessive references", async () => {
    const f = await fixture(), sender = task(f, "sender"), recipient = task(f, "recipient"), other = task(f, "other");
    const path = join(f.workspace, "draft.txt");
    await writeFile(path, "shared file");
    const [draft] = await f.registry.attachmentStore().prepare(sender.id, [path]);
    const foreign = await publish(f, other, [path]);
    const store = f.registry.coordinationStore(), ctx = context(f, "transport-sender");
    for (const ids of [[draft!.id], [randomUUID()], [foreign[0]!.id], [draft!.id, draft!.id], Array.from({ length: 9 }, () => randomUUID())]) {
      expect(() => store.send(input(sender, recipient, { attachmentIds: ids }), ctx)).toThrow();
    }
    expect(store.outbox(mailbox(sender), ctx).messages).toHaveLength(0);
  });

  it("does not transfer an external single-file grant even to the same principal", async () => {
    const f = await fixture(), sender = task(f, "sender"), recipient = task(f, "recipient");
    const path = join(f.root, "outside-project.txt");
    await writeFile(path, "separate single-file consent");
    const [ref] = await publish(f, sender, [path]);
    expect(ref?.scope).toBe("single-file");
    await expect(f.registry.attachmentStore().readText(sender.id, ref!.id, PRINCIPAL)).resolves.toMatchObject({
      content: "separate single-file consent",
    });
    expect(() => f.registry.coordinationStore().send(input(sender, recipient, { attachmentIds: [ref!.id] }),
      context(f, "transport-sender"))).toThrow(/not transferable/u);
    expect(f.registry.coordinationStore().outbox(mailbox(sender), context(f, "transport-sender")).messages).toHaveLength(0);
  });

  it("rolls back an entire broadcast if even one recipient lacks the existing principal scope", async () => {
    const f = await fixture(), sender = task(f, "sender");
    const recipients = [task(f, "candidate-a"), task(f, "candidate-b")].sort((a, b) => a.id.localeCompare(b.id));
    const eligible = recipients[0]!, foreign = recipients[1]!;
    // The valid recipient sorts first, proving rollback after an actual first insert.
    database(f).prepare("UPDATE tasks SET principal_id = ? WHERE id = ?").run("another-principal", foreign.id);
    const path = join(f.workspace, "shared.txt"); await writeFile(path, "shared");
    const [ref] = await publish(f, sender, [path]);
    const store = f.registry.coordinationStore(), ctx = context(f, "transport-sender");
    const request = { sourceTaskId: sender.id, sourceSessionId: "mailbox-sender", sourceAgentId: "sender",
      targetTaskIds: [eligible.id, foreign.id], content: "References remain advisory.", attachmentIds: [ref!.id],
      deliveryMode: "piggyback" as const, idempotencyKey: "atomic" };
    expect(() => store.broadcast(request, ctx)).toThrow(/same principal/u);
    expect(store.outbox(mailbox(sender), ctx).messages).toHaveLength(0);
    expect(store.piggybackForSession(context(f, "transport-" + eligible.agent.id))).toBeNull();
    const sent = store.broadcast({ ...request, targetTaskIds: [eligible.id] }, ctx);
    expect(sent).toMatchObject({ createdCount: 1, messages: [{ senderSequence: 1, attachments: [ref] }] });
  });

  it("keeps reply attachment validation and the parent acknowledgement in one transaction", async () => {
    const f = await fixture(), sender = task(f, "sender"), recipient = task(f, "recipient");
    const path = join(f.workspace, "response.txt"); await writeFile(path, "response");
    const [ref] = await publish(f, recipient, [path]);
    const store = f.registry.coordinationStore();
    const parent = store.send(input(sender, recipient, { deliveryMode: "piggyback" }),
      context(f, "transport-sender")).message;
    const request = { sourceTaskId: recipient.id, sourceSessionId: "mailbox-recipient", sourceAgentId: "recipient",
      replyToMessageId: parent.id, content: "Read this authorised reference.", deliveryMode: "piggyback" as const,
      attachmentIds: [randomUUID()], idempotencyKey: "reply" };
    expect(() => store.reply(request, context(f, "transport-recipient"))).toThrow();
    expect(store.outbox(mailbox(sender), context(f, "transport-sender")).messages[0]).toMatchObject({
      acknowledgedAt: null, repliedAt: null,
    });
    const sent = store.reply({ ...request, attachmentIds: [ref!.id] }, context(f, "transport-recipient"));
    expect(sent.message.attachments).toEqual([ref]);
    expect(store.outbox(mailbox(sender), context(f, "transport-sender")).messages[0]).toMatchObject({ deliveryState: "replied" });
    expect(store.piggybackForSession(context(f, "transport-recipient"))).toBeNull();
    expect(store.piggybackForSession(context(f, "transport-sender"))?.messages[0]?.attachments).toEqual([ref]);
  });

  it("counts attachment metadata in the piggyback budget and never reads an omitted no-ack message", async () => {
    const f = await fixture(), sender = task(f, "sender"), recipient = task(f, "recipient");
    const path = join(f.workspace, "budget.txt"); await writeFile(path, "budget");
    const [ref] = await publish(f, sender, [path]);
    const store = f.registry.coordinationStore();
    const sent = store.send(input(sender, recipient, { attachmentIds: [ref!.id],
      deliveryMode: "piggyback", requiresAcknowledgement: false }), context(f, "transport-sender")).message;
    const omitted = store.piggybackForSession(context(f, "transport-recipient"), { maxBytes: 512 });
    expect(omitted).toMatchObject({ messages: [], pendingCount: 1, truncated: true });
    expect(store.outbox(mailbox(sender), context(f, "transport-sender")).messages[0]?.readAt).toBeNull();
    const delivered = store.piggybackForSession(context(f, "transport-recipient"));
    expect(delivered).toMatchObject({ pendingCount: 0, messages: [{ id: sent.id, attachments: [ref] }] });
    expect(store.piggybackForSession(context(f, "transport-recipient"))).toBeNull();
  });

  it("preserves immutable references while reads report changed, moved, deleted or revoked files", async () => {
    const f = await fixture(), sender = task(f, "sender"), recipient = task(f, "recipient");
    const path = join(f.workspace, "lifetime.txt"); await writeFile(path, "original");
    const [ref] = await publish(f, sender, [path]);
    const request = input(sender, recipient, { attachmentIds: [ref!.id] });
    const store = f.registry.coordinationStore();
    store.send(request, context(f, "transport-sender"));
    await writeFile(path, "changed bytes");
    await expect(f.registry.attachmentStore().readText(sender.id, ref!.id, PRINCIPAL))
      .rejects.toMatchObject({ code: "ATTACHMENT_CHANGED" });
    await rename(path, path + ".moved");
    await expect(f.registry.attachmentStore().readText(sender.id, ref!.id, PRINCIPAL)).rejects.toThrow();
    await rm(path + ".moved");
    expect(store.send(request, context(f, "transport-sender"))).toMatchObject({
      created: false, message: { attachments: [ref] },
    });
    database(f).prepare("UPDATE tasks SET principal_id = ? WHERE id = ?").run("new-principal", sender.id);
    await expect(f.registry.attachmentStore().readText(sender.id, ref!.id, PRINCIPAL))
      .rejects.toMatchObject({ code: "ATTACHMENT_ACCESS_DENIED" });
  });

  it("advertises optional IDs on the three existing send operations without changing reader approval", async () => {
    const f = await fixture();
    const tools = createTaskGatewayToolDefinitions(f.registry, f.workspace, "fixture");
    for (const name of ["tasks.coordination.send", "tasks.coordination.broadcast", "tasks.coordination.reply"]) {
      const tool = tools.find(value => value.spec.name === name);
      expect(tool?.spec).toMatchObject({ version: name === "tasks.coordination.broadcast" ? "2.2.0" : "2.3.0", inputSchema: {
        properties: { attachmentIds: { type: "array", maxItems: 8, uniqueItems: true } },
      } });
      expect(tool?.spec.inputSchema?.required).not.toContain("attachmentIds");
    }
    expect(tools.find(value => value.spec.name === "tasks.attachments.read_image")?.spec).toMatchObject({
      requiredCapabilities: ["tasks.read", "files.read"], permissionLevel: "workspace", approvalMode: "single-use",
    });
  });
});
