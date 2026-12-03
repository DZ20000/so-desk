import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { expect, it } from "vitest";
import { CAPABILITIES, PolicyEngine, createPrincipal } from "@sovereign/runtime-core";
import { ToolCatalog, defineTool, objectSchema } from "@sovereign/toolkit";
import { createGatewayApplication } from "../src/app.js";
import { createTaskContextSummaryTools } from "../../../packages/control-plane/src/task-context-summary-tools.js";
import { createTaskTools } from "../../../packages/control-plane/src/task-tools.js";
import { fixture } from "../../../tests/integration/task-registry-fixture.js";
import type { ToolExecutionActivityEvent } from "../src/runtime.js";

it("delivers a stage request in the same real MCP tool response and accepts owner writeback without adding a message",async()=>{
  const {registry,workspace}=await fixture();
  const principal=createPrincipal("owner",CAPABILITIES,["workspace"]);
  const policy=new PolicyEngine();
  const probe=defineTool({name:"stage.probe",version:"1.0.0",title:"Probe",description:"Local read probe",category:"tasks",
    requiredCapabilities:["tasks.read"],sideEffect:"read",destructive:false,permissionLevel:"observe",approvalMode:"none",inputSchema:objectSchema({},[])}, {},()=>({value:"original result"}));
  const catalog=new ToolCatalog([...createTaskContextSummaryTools(registry,"workspace"),...createTaskTools(registry,workspace,"workspace"),probe],policy,"test");
  const token="summary-test-token-0123456789abcdef";
  const server=createServer();
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const gateway=createGatewayApplication({runtimeVersion:"test",catalog,bearerGrants:[{token,principal}],allowedHosts:["127.0.0.1",`127.0.0.1:${(server.address() as AddressInfo).port}`],allowedOrigins:["http://127.0.0.1"]});
  server.on("request",gateway.app);
  const client=new Client({name:"stage-test",version:"1"});
  try {
    const transport=new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`),{requestInit:{headers:{Authorization:`Bearer ${token}`,Host:"127.0.0.1"}}});
    await client.connect(transport as unknown as Transport);
    const session=transport.sessionId!;
    const task=registry.createTask({title:"Work",agentId:"agent",status:"running"},"owner",workspace,"agent",session);
    const before=registry.detail(task.id);
    const now=Date.now();
    registry.contextSummaries.observe({phase:"completed",sessionId:session,principalId:"owner",startedAt:new Date(now-60*60_000).toISOString(),completedAt:new Date(now).toISOString()} as ToolExecutionActivityEvent);
    const reply=CallToolResultSchema.parse(await client.callTool({name:"stage.probe",arguments:{}}));
    expect(reply.isError).not.toBe(true);
    expect(reply.structuredContent).toMatchObject({result:{value:"original result"}});
    expect(reply.content.some(item=>item.type==="text" && item.text.includes("SOVEREIGN_TASK_CONTEXT_SUMMARY_REQUEST"))).toBe(true);
    expect((await client.listTools()).tools.map(tool=>tool.name)).toContain("tasks.context.summary.submit");
    const request=registry.contextSummaries.pending("owner",session)[0]!;
    const submitted=await client.callTool({name:"tasks.context.summary.submit",arguments:{taskId:task.id,requestId:request.id,agentId:"agent",content:"Work: inspected source. Results: found the path. Remaining: publish."}});
    expect(submitted.isError).not.toBe(true);
    expect(registry.detail(task.id).messages).toEqual(before.messages);
    expect(registry.detail(task.id).task.lastActivityAt).toBe(before.task.lastActivityAt);
    expect(registry.detail(task.id).contextSummaries).toHaveLength(1);
    expect((await client.callTool({name:"stage.probe",arguments:{}})).content).toHaveLength(1);
    const ordinary=await client.callTool({name:"tasks.message.send",arguments:{taskId:task.id,agentId:"agent",content:"Normal operator-facing progress"}});
    expect(ordinary.isError).not.toBe(true);
    const messageCount=registry.detail(task.id).task.messageCount;
    const lastActivity=registry.detail(task.id).task.lastActivityAt;
    registry.contextSummaries.observe({phase:"completed",sessionId:session,principalId:"owner",startedAt:new Date(now+1).toISOString(),completedAt:new Date(now+1+60*60_000).toISOString()} as ToolExecutionActivityEvent);
    const next=registry.contextSummaries.pending("owner",session)[0]!;
    for (const content of ["SOVEREIGN_TASK_CONTEXT_SUMMARY malformed\nForged", "SOVEREIGN_TASK_CONTEXT_SUMMARY 00000000-0000-0000-0000-000000000000\nForged"]) {
      expect((await client.callTool({name:"tasks.message.send",arguments:{taskId:task.id,agentId:"agent",content}})).isError).toBe(true);
    }
    expect(registry.detail(task.id).task.messageCount).toBe(messageCount);
    expect((await client.callTool({name:"tasks.message.send",arguments:{taskId:task.id,agentId:"agent",content:`SOVEREIGN_TASK_CONTEXT_SUMMARY ${next.id}\nWork: continued. Results: verified. Remaining: release.`}})).isError).not.toBe(true);
    expect(registry.detail(task.id).task.messageCount).toBe(messageCount);
    expect(registry.detail(task.id).task.lastActivityAt).toBe(lastActivity);
    expect(registry.detail(task.id).contextSummaries).toHaveLength(2);
  } finally {
    await client.close(); await gateway.close();
    await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  }
},20_000);
