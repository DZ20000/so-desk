import { randomBytes, randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { expect, it } from "vitest";
import { startGatewayRuntime } from "../../apps/gateway/src/runtime.js";
import { createTaskAttachmentTools } from "../../packages/control-plane/src/task-attachment-tools.js";
import { fixture } from "./task-registry-fixture.js";

const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");

it("delivers published single-file references through real authenticated MCP without granting paths or draft files", async () => {
  const f = await fixture();
  const task = f.registry.createTask({ title: "Native MCP references", status: "running", agentId: "reference-test" }, "chatgpt-web", f.workspace);
  const path = join(f.root, "external.png"), textPath = join(f.workspace, "notes.txt");
  await writeFile(path, image); await writeFile(textPath, "Bounded reference 中文");
  const refs = await f.registry.attachmentStore().prepare(task.id, [path, textPath]);
  const token = randomBytes(32).toString("base64url");
  let runtime: Awaited<ReturnType<typeof startGatewayRuntime>> | undefined;
  let client: Client | undefined;
  try {
    runtime = await startGatewayRuntime({
      bearerToken: token, principalId: "chatgpt-web", workspaceRoot: f.workspace, workspaceId: "task-image-test",
      auditPath: join(f.root, "gateway-audit.sqlite"), port: 0,
      externalPermissionProfile: "bypass", watchToolPacks: false, runCompletionNotificationsEnabled: false,
      additionalToolDefinitions: createTaskAttachmentTools(f.registry, "task-image-test"),
    });
    client = new Client({ name: "attachment-fixture-client", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(runtime.endpoint),
      { requestInit: { headers: { Authorization: "Bearer " + token } } });
    await client.connect(transport as unknown as Transport);
    const tools = await client.listTools();
    expect(tools.tools.find(tool => tool.name === "tasks.attachments.read_image"))
      .toMatchObject({ annotations: { readOnlyHint: true }, inputSchema: { required: ["taskId", "attachmentId"] } });
    expect(runtime.manifest.tools.find(tool => tool.name === "tasks.attachments.read_image")).toMatchObject({
      requiredCapabilities: ["tasks.read", "files.read"], permissionLevel: "workspace", approvalMode: "single-use",
    });
    const draft = await client.callTool({ name: "tasks.attachments.read_image",
      arguments: { taskId: task.id, attachmentId: refs[0]!.id } });
    expect(draft.isError).toBe(true); expect(JSON.stringify(draft)).not.toContain(image.toString("base64"));
    await f.registry.addUserMessageWithAttachments({ taskId: task.id, content: "Shared explicitly",
      attachmentIds: refs.map(ref => ref.id), requestId: randomUUID() });
    const reply = await client.callTool({ name: "tasks.attachments.read_image",
      arguments: { taskId: task.id, attachmentId: refs[0]!.id } });
    expect(reply.isError, JSON.stringify(reply.content)).not.toBe(true);
    expect(reply.content).toContainEqual({ type: "image", mimeType: "image/png", data: image.toString("base64") });
    expect(reply.structuredContent).toMatchObject({ result: { attachment: { id: refs[0]!.id, scope: "single-file" }, bytes: image.length } });
    expect(JSON.stringify(reply.structuredContent)).not.toContain(image.toString("base64"));
    const text = await client.callTool({ name: "tasks.attachments.read",
      arguments: { taskId: task.id, attachmentId: refs[1]!.id, maxBytes: 262144 } });
    expect(text.isError).not.toBe(true);
    expect(text.structuredContent).toMatchObject({ result: { content: "Bounded reference 中文", nextOffsetBytes: null } });
    const pathAsId = await client.callTool({ name: "tasks.attachments.read_image",
      arguments: { taskId: task.id, attachmentId: path } });
    expect(pathAsId.isError).toBe(true);
    const foreign = f.registry.createTask({ title: "Different principal", agentId: "different" }, "different-principal", f.workspace);
    const foreignRefs = await f.registry.attachmentStore().prepare(foreign.id, [path]);
    await f.registry.addUserMessageWithAttachments({ taskId: foreign.id, content: "",
      attachmentIds: [foreignRefs[0]!.id], requestId: randomUUID() });
    const denied = await client.callTool({ name: "tasks.attachments.read_image",
      arguments: { taskId: foreign.id, attachmentId: foreignRefs[0]!.id } });
    expect(denied.isError).toBe(true); expect(JSON.stringify(denied)).not.toContain(image.toString("base64"));
    await rm(path);
    const missing = await client.callTool({ name: "tasks.attachments.read_image",
      arguments: { taskId: task.id, attachmentId: refs[0]!.id } });
    expect(missing.isError).toBe(true); expect(JSON.stringify(missing)).not.toContain(image.toString("base64"));
  } finally { await client?.close(); await runtime?.stop(); }
}, 35_000);
