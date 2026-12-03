import { randomBytes, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { beforeEach, expect, it, vi } from "vitest";
import { startGatewayRuntime } from "../../apps/gateway/src/runtime.js";
import { handleTaskAttachmentRequest } from "../../apps/runtime-host/src/task-attachments.js";
import { createTaskTools } from "../../packages/control-plane/src/task-tools.js";
import { touchTaskSessionForToolActivity } from "../../packages/control-plane/src/task-gateway-integration.js";
import { compareTaskHistoryMessages, type DesktopTaskMessagePage, type DesktopTaskSummary } from "../../packages/control-plane-contract/src/index.js";
import { fixture } from "./task-registry-fixture.js";

type Fixture = Awaited<ReturnType<typeof fixture>>;
const principal = "merge-principal", instant = Date.parse("2026-11-30T12:00:00.000Z");
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(instant); });
function create(f: Fixture, title: string, agentId = title) {
  return f.registry.createTask({ title, summary: "Original context " + title, status: "succeeded", agentId, agentName: "Agent " + title }, principal, f.workspace);
}
function ref(f: Fixture, id: string) { return { taskId: id, expectedUpdatedAt: f.registry.requiredTask(id).updatedAt }; }
function merge(f: Fixture, source: DesktopTaskSummary, target: DesktopTaskSummary, operation: "merge" | "link" = "merge") {
  const preview = f.registry.organizeTasks({ mode: "preview", operation, projectId: source.projectId, taskIds: [source.id], targetTaskId: target.id });
  expect(preview.eligibleTaskIds).toContain(source.id);
  return f.registry.organizeTasks({ mode: "apply", operation, projectId: source.projectId, tasks: [preview.items[0]!.ref], target: preview.items[1]!.ref });
}
function restore(f: Fixture, source: DesktopTaskSummary) {
  return f.registry.organizeTasks({ mode: "apply", operation: "restore", projectId: source.projectId, tasks: [ref(f, source.id)] });
}

it("traverses every same-millisecond source identity through authenticated MCP v2 and reverse detail cursors", async () => {
  const f = await fixture(), source = create(f, "source"), target = create(f, "main");
  for (const task of [source, target]) for (let n = 0; n < 4; n++) {
    f.registry.addAgentMessage(task.id, task.title + " " + n, "assistant", task.agent.id!, task.agent.name!, principal);
  }
  const originals = [...f.registry.listMessages({ taskId: source.id }), ...f.registry.listMessages({ taskId: target.id })];
  merge(f, source, target);
  const detail = f.registry.detail(target.id, 2);
  expect(detail.task.messageCount).toBe(6);
  expect(detail.history).toMatchObject({ coverage: "merged", messageCount: 11, unreadUserMessageCount: 0 });
  expect(detail.oldestMessageSequence).toBeNull();
  const expected = [...originals, ...f.registry.listMessages({ taskId: target.id }).filter(m => !originals.some(old => old.id === m.id))].sort(compareTaskHistoryMessages);
  const token = randomBytes(32).toString("base64url");
  const gateway = await startGatewayRuntime({ bearerToken: token, principalId: principal, workspaceRoot: f.workspace,
    workspaceId: "merge-fixture", auditPath: join(f.root, "audit.sqlite"), port: 0, externalPermissionProfile: "bypass",
    watchToolPacks: false, runCompletionNotificationsEnabled: false, additionalToolDefinitions: createTaskTools(f.registry, f.workspace, "merge-fixture") });
  const client = new Client({ name: "merged-history-fixture", version: "1.0.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(gateway.endpoint), { requestInit: { headers: { Authorization: "Bearer " + token } } }) as unknown as Transport);
    const manifest = await client.listTools();
    expect(manifest.tools.find(tool => tool.name === "tasks.messages.list")?.inputSchema.properties).toHaveProperty("cursor");
    const ids: string[] = []; let cursor: string | undefined; let pages = 0;
    do {
      const raw = await client.callTool({ name: "tasks.messages.list", arguments: { taskId: target.id, limit: 2, ...(cursor === undefined ? {} : { cursor }) } });
      expect(raw.isError, JSON.stringify(raw)).not.toBe(true);
      const structured = raw.structuredContent as { result?: DesktopTaskMessagePage } & DesktopTaskMessagePage;
      const page = structured.result ?? structured;
      expect(page.schemaVersion).toBe("scr.task-messages/v2");
      expect(page.history.coverage).toBe("merged");
      ids.push(...page.messages.map(message => message.id));
      cursor = page.nextCursor ?? undefined; expect(++pages).toBeLessThan(20);
    } while (cursor);
    expect(ids).toEqual(expected.map(message => message.id));
  } finally { await client.close(); await gateway.stop(); }
  const reverse = [...detail.messages]; let before = detail.messages[0]!.historyCursor;
  while (reverse.length < expected.length) {
    const older = f.registry.detail(target.id, 2, before);
    expect(older.messages.length).toBeGreaterThan(0);
    reverse.unshift(...older.messages); before = older.messages[0]!.historyCursor;
  }
  expect(reverse.map(message => message.id)).toEqual(expected.map(message => message.id));
  const own = f.registry.readMessagePage({ taskId: target.id, afterSequence: 0, limit: 2 });
  expect(own.history).toMatchObject({ coverage: "task-only", sourceTaskIds: [target.id] });
  expect(own.history.availableSourceTaskIds).toContain(source.id);
  expect(own.nextAfterSequence).toBe(2); expect(own.nextCursor).toBeNull();
  expect(() => f.registry.readMessagePage({ taskId: target.id, afterSequence: 0, cursor: "start" })).toThrow(/not both/);
});

it("keeps duplicate marking separate, applies both CAS references and invalidates cursors when restored", async () => {
  const f = await fixture(), source = create(f, "source"), target = create(f, "main");
  merge(f, source, target, "link");
  expect(f.registry.detail(target.id).history).toBeUndefined();
  restore(f, source);
  const preview = f.registry.organizeTasks({ mode: "preview", operation: "merge", projectId: source.projectId, taskIds: [source.id], targetTaskId: target.id });
  vi.setSystemTime(instant + 10);
  f.registry.addAgentMessage(target.id, "Target changed", "assistant", target.agent.id!, undefined, principal);
  expect(() => f.registry.organizeTasks({ mode: "apply", operation: "merge", projectId: source.projectId,
    tasks: [preview.items[0]!.ref], target: preview.items[1]!.ref })).toThrowError(expect.objectContaining({ code: "STALE_HASH" }));
  expect(f.registry.organizeTasks({ mode: "preview", operation: "merge", projectId: source.projectId, taskIds: [source.id], targetTaskId: target.id },
    id => id === source.id).eligibleTaskIds).toEqual([]);
  merge(f, source, target);
  const cursor = f.registry.readMessagePage({ taskId: target.id, limit: 1 }).nextCursor!;
  expect(f.registry.taskHistorySource(target.id, source.id).id).toBe(source.id);
  expect(f.registry.snapshot().projects.flatMap(project => project.tasks).map(task => task.id)).toEqual([target.id]);
  const unrelated = create(f, "unrelated");
  expect(() => f.registry.taskHistorySource(target.id, unrelated.id)).toThrowError(expect.objectContaining({ code: "POLICY_DENIED" }));
  restore(f, source);
  expect(() => f.registry.taskHistorySource(target.id, source.id)).toThrowError(expect.objectContaining({ code: "POLICY_DENIED" }));
  expect(() => f.registry.readMessagePage({ taskId: target.id, cursor })).toThrowError(expect.objectContaining({ code: "STALE_HASH" }));
  expect(f.registry.detail(source.id).messages[0]!.taskId).toBe(source.id);
});

it("preserves source attachments and answered questions, routes a new answer to the main Task and denies restored source reads", async () => {
  const f = await fixture();
  const pair = [create(f, "source"), create(f, "main")].sort((a, b) => a.id.localeCompare(b.id));
  const target = pair[0]!, source = pair[1]!;
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
  await writeFile(join(f.workspace, "merge.png"), png);
  await f.registry.addAgentReply(source.id, "Original choices", source.agent.id!, source.agent.name!, principal, null, f.workspace, [
    { type: "image", path: "merge.png", alt: "Original attachment" },
    ...["before", "after"].map(questionId => ({ type: "choices" as const, questionId, prompt: questionId, options: [{ id: "yes", label: "Keep original" }] })),
  ]);
  const question = f.registry.detail(source.id).messages.find(m => m.role === "assistant")!;
  const request = { taskId: source.id, content: "Keep original", attachmentIds: [], requestId: randomUUID(),
    replyAnswer: { messageId: question.id, questionId: "before", optionId: "yes" } };
  const saved = await f.registry.addUserMessageWithAttachments(request);
  f.registry.heartbeat({ taskId: source.id, agentId: source.agent.id!, acknowledgeThroughSequence: saved.newestMessageSequence! }, principal);
  const originalAnswer = saved.replyAnswerReceipt!.messageId, reference = question.attachments![0]!;
  for (let i = 0; i < 40; i++) f.registry.addAgentMessage(source.id, "Same tick source history " + i, "assistant", source.agent.id!, undefined, principal);
  merge(f, source, target);
  const count = f.registry.requiredTask(target.id).messageCount;
  const replay = await f.registry.addUserMessageWithAttachments({ ...request, taskId: target.id, requestId: randomUUID() });
  expect(replay.replyAnswerReceipt?.messageId).toBe(originalAnswer);
  expect(f.registry.requiredTask(target.id).messageCount).toBe(count);
  const answered = await f.registry.addUserMessageWithAttachments({ ...request, taskId: target.id, requestId: randomUUID(), replyAnswer: { ...request.replyAnswer, questionId: "after" } });
  expect(answered.userMessageReceipt).toMatchObject({ id: answered.replyAnswerReceipt?.messageId, taskId: target.id, content: "Keep original" });
  expect(answered.messages.some(message => message.id === answered.userMessageReceipt?.id)).toBe(false);
  expect(f.registry.listMessages({ taskId: target.id }).some(message => message.id === answered.userMessageReceipt?.id)).toBe(true);
  const retained = f.registry.listMessages({ taskId: source.id }).find(m => m.id === question.id)!;
  expect(retained).toMatchObject({ id: question.id, taskId: source.id, sequence: question.sequence, agentId: source.agent.id, attachments: [reference] });
  expect(retained.blocks?.[2]).toMatchObject({ type: "choices", answer: { messageId: answered.replyAnswerReceipt?.messageId } });
  const controller = { taskAttachments: () => f.registry.attachmentStore(), taskDetail: (id: string, limit: number) => f.registry.detail(id, limit),
    taskHistorySource: f.registry.taskHistorySource.bind(f.registry) } as unknown as Parameters<typeof handleTaskAttachmentRequest>[0];
  const read = () => handleTaskAttachmentRequest(controller, "tasks.attachments.preview-image",
    { taskId: target.id, sourceTaskId: source.id, attachmentId: reference.id, offsetBytes: 0 }, async () => { throw new Error("No picker"); });
  const image = await read() as { imageBase64: string };
  expect(Buffer.from(image.imageBase64, "base64")).toEqual(png);
  restore(f, source);
  await expect(read()).rejects.toMatchObject({ code: "POLICY_DENIED" });
});

it("reads source stage summaries with their original Task ranges after merging", async () => {
  const f = await fixture();
  const source = f.registry.createTask({ title: "Summary source", agentId: "worker", status: "running" }, principal, f.workspace, "agent", "summary-session");
  f.registry.addAgentMessage(source.id, "Source stage", "assistant", "worker", undefined, principal, "summary-session");
  vi.setSystemTime(instant + 60 * 60_000);
  f.registry.heartbeat({ taskId: source.id, agentId: "worker" }, principal, "summary-session");
  touchTaskSessionForToolActivity(f.registry, { id: "source-work", phase: "completed", toolName: "files.read_text", principalId: principal, sessionId: "summary-session",
    startedAt: new Date(instant).toISOString(), completedAt: new Date(Date.now()).toISOString(), outcome: "succeeded" } as Parameters<typeof touchTaskSessionForToolActivity>[1]);
  const request = f.registry.contextSummaries.pending(principal, "summary-session")[0]!;
  const summary = f.registry.contextSummaries.submit(source.id, request.id, "worker", principal, "summary-session", "Original stage context.");
  f.registry.updateTask({ taskId: source.id, agentId: "worker", status: "succeeded" }, principal, "summary-session");
  f.registry.closeSession(principal, "summary-session", "fixture finished");
  const target = create(f, "main");
  merge(f, source, target);
  expect(f.registry.detail(target.id).contextSummaries).toContainEqual(summary);
  expect(f.registry.contextSummaries.messages(source.id, summary.id, principal).some(message => message.content === "Source stage")).toBe(true);
});

it("reads a merged context with maximum legal Task metadata without exceeding response budgets", async () => {
  const f = await fixture(), unit = "\ud800";
  const maximum = { title: unit.repeat(200), summary: unit.repeat(2000), currentStep: unit.repeat(400),
    progressLabel: unit.repeat(240), progressCurrent: 1_000_000, progressTotal: 1_000_000,
    agentName: unit.repeat(160), status: "succeeded" as const,
    steps: Array.from({ length: 100 }, (_, i) => ({ id: unit.repeat(125) + String(i).padStart(3, "0"),
      title: unit.repeat(240), status: "succeeded" as const, updatedAt: new Date(instant).toISOString() })) };
  const source = f.registry.createTask({ ...maximum, agentId: "source" }, principal, f.workspace);
  const target = f.registry.createTask({ ...maximum, agentId: "main" }, principal, f.workspace);
  merge(f, source, target);
  const page = f.registry.readMessagePage({ taskId: target.id, limit: 500 });
  const context = page.messages.find(message => message.content.startsWith("Merged Task context:"))!;
  expect(context).toBeDefined();
  expect(JSON.parse(context.content.slice(context.content.indexOf("\n") + 1))).toMatchObject({
    taskId: source.id, summary: source.summary, steps: source.steps,
  });
  const detail = f.registry.detail(target.id);
  const pageBytes = Buffer.byteLength(JSON.stringify(page, null, 2)), detailBytes = Buffer.byteLength(JSON.stringify(detail, null, 2));
  expect(pageBytes).toBeLessThanOrEqual(512 * 1024);
  expect(detailBytes).toBeLessThanOrEqual(640 * 1024);
  expect(detail.messages.some(message => message.id === context.id)).toBe(true);
  console.info(JSON.stringify({ mergeMaximumMetadataBytes: { page: pageBytes, detail: detailBytes } }));
});
