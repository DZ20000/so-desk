import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { expect, it } from "vitest";
import { CAPABILITIES, createPrincipal, jsonResponseSize, MIN_RESPONSE_BUDGET, PolicyEngine } from "../../packages/runtime-core/src/index.js";
import { ToolCatalog } from "../../packages/toolkit/dist/index.js";
import { createGatewayApplication } from "../../apps/gateway/src/app.js";
import { createTaskTools } from "../../packages/control-plane/src/task-tools.js";
import { createTaskGatewaySessionCallbacks } from "../../packages/control-plane/src/task-gateway-integration.js";
import type { DesktopTaskInbox, TaskCoordinationPiggybackInbox, TaskListPage } from "../../packages/control-plane-contract/src/index.js";
import { context, database, fixture, input, PRINCIPAL, task } from "./task-coordination-piggyback-fixture.js";

it.each(["minimal", "summary"] as const)("budgets real Task SQL + HTTP + both actual session inboxes, including %s result", async detail => {
  const f = await fixture();
  const callbacks = createTaskGatewaySessionCallbacks(f.registry);
  const catalog = new ToolCatalog(createTaskTools(f.registry, f.workspace, "work"), new PolicyEngine(), "test");
  const principal = createPrincipal(PRINCIPAL, CAPABILITIES, ["work"]);
  const token = "fixture-" + "b".repeat(32);
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const host = "127.0.0.1:" + (server.address() as AddressInfo).port;
  const gateway = createGatewayApplication({
    catalog, runtimeVersion: "fixture", allowedHosts: [host], allowedOrigins: [], bearerGrants: [{ token, principal }],
    onTaskOperatorInbox: request => callbacks.onTaskOperatorInbox!({ ...request, workspaceRoot: f.workspace }),
    onTaskCoordinationInbox: request => callbacks.onTaskCoordinationInbox!({ ...request, workspaceRoot: f.workspace }),
  });
  server.on("request", gateway.app);
  const client = new Client({ name: "real-task-budget-fixture", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL("http://" + host + "/mcp"), {
    requestInit: { headers: { Authorization: "Bearer " + token } },
  });
  try {
    await client.connect(transport as unknown as Transport);
    expect(transport.sessionId).toEqual(expect.any(String));
    const own = f.registry.createTask({
      title: "GPU target", summary: "中".repeat(2000), agentId: "owner", agentName: "Current owner", status: "running",
    }, PRINCIPAL, f.workspace, "agent", transport.sessionId!);
    f.registry.createTask({ title: "GPU second", summary: "中".repeat(2000) }, PRINCIPAL, f.workspace);
    const sender = task(f, "sender", "sender-transport"), unrelated = task(f, "unrelated", "unrelated-transport");
    f.registry.addUserMessage(own.id, "Complete current user input " + "字".repeat(4000));
    f.registry.addUserMessage(unrelated.id, "Never piggyback another Task");
    const full = f.registry.inboxForSession(PRINCIPAL, transport.sessionId!, f.workspace)!;
    const firstUser = full.entries[0]!.pendingUserMessages[0]!;
    const coordination = f.registry.coordinationStore().send(input(sender, own, {
      kind: "notice", deliveryMode: "piggyback", content: "Complete advisory " + "文".repeat(1800),
    }), context(f, "sender-transport"));
    const reply = await client.callTool({
      name: "tasks.list", arguments: { query: "GPU", cursor: "start", detail, ...MIN_RESPONSE_BUDGET },
    }) as CallToolResult;
    const payload = reply.structuredContent as {
      result: TaskListPage & { error?: { code: string }; responseBudget: Record<string, unknown> };
      operatorInbox: DesktopTaskInbox; coordinationInbox: TaskCoordinationPiggybackInbox;
    };
    if (detail === "summary") {
      expect(reply.isError).toBe(true);
      expect(payload.result.error?.code).toBe("POLICY_DENIED");
    } else {
      expect(reply.isError).not.toBe(true);
      expect(payload.result.projects.flatMap(project => project.tasks).length).toBeGreaterThan(0);
      expect(payload.result.totalTaskCount).toBe(2);
    }
    const size = jsonResponseSize(reply);
    expect(size.utf8Bytes).toBeLessThanOrEqual(MIN_RESPONSE_BUDGET.maxBytes);
    expect(size.estimatedTokens).toBeLessThanOrEqual(MIN_RESPONSE_BUDGET.maxEstimatedTokens);
    expect(payload.result.responseBudget).toMatchObject(size);
    expect(payload.operatorInbox).toMatchObject({
      totalTaskCount: 1, totalPendingUserMessageCount: 1, truncated: true,
      nextCall: { tool: "tasks.messages.list", arguments: { taskId: own.id, afterSequence: firstUser.sequence - 1, limit: 1 } },
    });
    expect(payload.operatorInbox.entries.flatMap(entry => entry.pendingUserMessages)).toEqual([]);
    expect(JSON.stringify(payload.operatorInbox)).not.toContain(unrelated.id);
    expect(payload.coordinationInbox).toMatchObject({ messages: [], pendingCount: 1, truncated: true });
    const db = database(f);
    expect(db.prepare("SELECT agent_ack_sequence FROM tasks WHERE id = ?").get(own.id)).toEqual({ agent_ack_sequence: 0 });
    expect(db.prepare("SELECT delivered_at, read_at FROM task_coordination_v2_messages WHERE id = ?").get(coordination.message.id))
      .toEqual({ delivered_at: null, read_at: null });
    expect(f.registry.inboxForSession(PRINCIPAL, transport.sessionId!, f.workspace)!.entries[0]!.pendingUserMessages[0]!.content)
      .toBe(firstUser.content);
    const block = reply.content[0];
    expect(block?.type).toBe("text");
    if (block?.type === "text") {
      expect(block.text).toContain("none were delivered");
      expect(block.text).toContain("Do not acknowledge undelivered");
    }
  } finally {
    await client.close();
    await gateway.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
