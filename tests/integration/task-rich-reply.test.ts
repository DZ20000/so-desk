import { randomBytes, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { expect, it } from "vitest";
import { startGatewayRuntime } from "../../apps/gateway/src/runtime.js";
import { handleTaskAttachmentRequest } from "../../apps/runtime-host/src/task-attachments.js";
import { createTaskTools } from "../../packages/control-plane/src/task-tools.js";
import { TaskRegistry } from "../../packages/control-plane/src/task-registry.js";
import { serializeControlProtocolMessage, type TaskImagePreview } from "../../packages/control-plane-contract/src/index.js";
import { replyImageFixture } from "./task-reply-image-fixture.js";
import { fixture } from "./task-registry-fixture.js";

it("sends agent-defined blocks through MCP, previews a real scoped PNG, saves one original-Task answer and replays after reopening", async () => {
  const f = await fixture(), agent = "reply-agent", principal = "chatgpt-web";
  const task = f.registry.createTask({ title: "Rich reply", projectRoot: join(f.root, "logical-project"), agentId: agent, status: "running" }, principal, f.workspace);
  const png = replyImageFixture();
  const path = join(f.workspace, "preview.png"); await writeFile(path, png);
  const blocks = [ { type: "tabs" as const, tabs: [
    { id: "preview", label: "Preview", blocks: [{ type: "image" as const, path: "preview.png", alt: "Local preview" }] },
    { id: "details", label: "Details", blocks: [{ type: "markdown" as const, text: "**PNG** original file" }] }] },
    { type: "choices" as const, questionId: "style", prompt: "Which version?", options: [{ id: "mountain", label: "Mountain" }, { id: "coast", label: "Coast" }] } ];
  const token = randomBytes(32).toString("base64url");
  const gateway = await startGatewayRuntime({ bearerToken: token, principalId: principal, workspaceRoot: f.workspace,
    workspaceId: "rich-reply-test", auditPath: join(f.root, "audit.sqlite"), port: 0, externalPermissionProfile: "bypass",
    watchToolPacks: false, runCompletionNotificationsEnabled: false, additionalToolDefinitions: createTaskTools(f.registry, f.workspace, "rich-reply-test") });
  const client = new Client({ name: "rich-reply-fixture", version: "1.0.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(gateway.endpoint), { requestInit: { headers: { Authorization: "Bearer " + token } } }) as unknown as Transport);
    const manifest = await client.listTools();
    expect(manifest.tools.find(t => t.name === "tasks.message.send")?.inputSchema.properties).toHaveProperty("blocks");
    const result = await client.callTool({ name: "tasks.message.send", arguments: { taskId: task.id, agentId: agent, content: "Choose a version", blocks } });
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    for (const patch of [{ agentId: "wrong-agent" }, { blocks: [{ type: "image", path: "../outside.png", alt: "Denied" }] }]) {
      const denied = await client.callTool({ name: "tasks.message.send", arguments: { taskId: task.id, agentId: agent, content: "Denied", blocks, ...patch } });
      expect(denied.isError).toBe(true);
    }
  } finally { await client.close(); await gateway.stop(); }
  const message = f.registry.detail(task.id).messages.findLast(m => m.role === "assistant")!;
  const image = message.blocks?.[0];
  if (image?.type !== "tabs" || image.tabs[0]?.blocks[0]?.type !== "image") throw new Error("Missing published image");
  const reference = message.attachments![0]!;
  expect(image.tabs[0].blocks[0].attachmentId).toBe(reference.id);
  expect(reference.scope).toBe("workspace");
  expect(JSON.stringify(message.blocks)).not.toContain('"path"');
  const controller = { taskAttachments: () => f.registry.attachmentStore(), taskDetail: (id: string, limit: number) => f.registry.detail(id, limit),
    addTaskUserMessageWithAttachments: f.registry.addUserMessageWithAttachments.bind(f.registry) } as unknown as Parameters<typeof handleTaskAttachmentRequest>[0];
  const call = (method: string, input: unknown) => handleTaskAttachmentRequest(controller, method, input, async () => { throw new Error("No native picker expected"); });
  const pieces: Buffer[] = []; let offsetBytes = 0;
  do {
    const image = await call("tasks.attachments.preview-image", { taskId: task.id, attachmentId: reference.id, offsetBytes }) as TaskImagePreview;
    expect(Buffer.byteLength(serializeControlProtocolMessage({ v: 1, session: "fixture", kind: "response", id: "preview", ok: true, result: image }))).toBeLessThan(1_048_576);
    pieces.push(Buffer.from(image.imageBase64, "base64")); offsetBytes = image.nextOffsetBytes ?? 0;
  } while (offsetBytes);
  expect(png.length).toBeGreaterThan(1_048_576);
  expect(pieces.length).toBeGreaterThan(1);
  expect(Buffer.concat(pieces)).toEqual(png);
  const foreign = f.registry.createTask({ title: "Other", agentId: agent }, principal, f.workspace);
  await expect(call("tasks.attachments.preview-image", { taskId: foreign.id, attachmentId: reference!.id })).rejects.toMatchObject({ code: "ATTACHMENT_NOT_FOUND" });
  const answer = { taskId: task.id, content: "Mountain", attachmentIds: [], requestId: randomUUID(), replyAnswer: { messageId: message.id, questionId: "style", optionId: "mountain" } };
  await expect(call("tasks.message.user.with-attachments", { ...answer, taskId: foreign.id })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(call("tasks.message.user.with-attachments", { ...answer, replyAnswer: { ...answer.replyAnswer, optionId: "forged" } })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  for (let i = 0; i < 35; i++) f.registry.addUserMessage(task.id, "Later history " + i);
  const first = await call("tasks.message.user.with-attachments", answer);
  expect(first).toMatchObject({ replyAnswerReceipt: { sourceMessageId: message.id, questionId: "style", optionId: "mountain" } });
  await call("tasks.message.user.with-attachments", { ...answer, requestId: randomUUID() });
  await expect(call("tasks.message.user.with-attachments", { ...answer, content: "Coast", replyAnswer: { ...answer.replyAnswer, optionId: "coast" } })).rejects.toMatchObject({ code: "TASK_MESSAGE_REPLAY_MISMATCH" });
  expect(f.registry.listMessages({ taskId: task.id }).filter(m => m.role === "user" && m.content === "Mountain")).toHaveLength(1);
  f.registry.close(); const reopened = new TaskRegistry({ databasePath: f.databasePath });
  try { expect(reopened.listMessages({ taskId: task.id }).find(m => m.id === message.id)?.blocks?.[1]).toMatchObject({ answer: { optionId: "mountain", label: "Mountain" } }); }
  finally { reopened.close(); }
});
