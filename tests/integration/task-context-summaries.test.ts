import { describe, expect, it, vi } from "vitest";
import type { ToolExecutionActivityEvent } from "../../apps/gateway/src/runtime.js";
import { fixture } from "./task-registry-fixture.js";
import { touchTaskSessionForToolActivity } from "../../packages/control-plane/src/task-gateway-integration.js";
import { MAX_TASK_DETAIL_BYTES } from "../../packages/control-plane/src/task-registry-model.js";

async function setup() {
  const f = await fixture();
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(new Date("2026-11-29T00:00:00Z"));
  const task = f.registry.createTask({title:"Stage work",agentId:"agent",status:"running"}, "owner", f.workspace, "agent", "session");
  const heartbeat = () => f.registry.heartbeat({taskId:task.id,agentId:"agent"},"owner","session");
  const work = (start: number, end: number, toolName="files.read_text") => {
    vi.setSystemTime(new Date(end)); heartbeat();
    touchTaskSessionForToolActivity(f.registry, {id:`work-${start}`,phase:"completed",toolName,principalId:"owner",sessionId:"session",
      startedAt:new Date(start).toISOString(),completedAt:new Date(end).toISOString(),outcome:"succeeded"} as ToolExecutionActivityEvent);
  };
  return {...f, task, work, heartbeat, start:Date.now()};
}

describe("same-session Task stage summaries",()=>{
  it("aggregates real work and short gaps, preserves originals and leaves ordinary messages and activity unchanged",async()=>{
    const {registry,task,start,work}=await setup();
    registry.addAgentMessage(task.id,"Completed first change","assistant","agent",undefined,"owner","session");
    work(start,start+30*60_000);
    expect(registry.contextSummaries.pending("owner","session")).toEqual([]);
    work(start+31*60_000,start+60*60_000);
    const [request]=registry.contextSummaries.pending("owner","session");
    expect(request).toMatchObject({activeDurationMs:60*60_000,fromSequence:1});
    const before=registry.detail(task.id);
    const result=registry.contextSummaries.submit(task.id,request!.id,"agent","owner","session","Work: implemented change. Results: verified. Remaining: release.");
    const after=registry.detail(task.id);
    expect(after.messages).toEqual(before.messages);
    expect(after.task).toEqual(before.task);
    expect(after.contextSummaries).toEqual([result]);
    expect(registry.contextSummaries.messages(task.id,result.id,"owner").some(m=>m.content==="Completed first change")).toBe(true);
    expect(registry.contextSummaries.pending("owner","session")).toEqual([]);
    expect(()=>registry.contextSummaries.submit(task.id,result.id,"agent","owner","session","overwrite")).toThrow(/immutable/);
  });
  it("pauses through a long idle gap while retaining actual work already observed; heartbeat adds no time",async()=>{
    const {registry,task,start,work,heartbeat}=await setup();
    work(start,start+30*60_000);
    vi.setSystemTime(new Date(start+6*60*60_000)); heartbeat();
    expect(registry.contextSummaries.pending("owner","session")).toEqual([]);
    work(start+6*60*60_000,start+6*60*60_000+30*60_000);
    const [request]=registry.contextSummaries.pending("owner","session");
    expect(request?.activeDurationMs).toBe(60*60_000);
    expect(registry.contextSummaries.list(task.id)).toEqual([]);
  });
  it("unions concurrent tools when a later-starting short operation completes first",async()=>{
    const {registry,start,work}=await setup();
    work(start+30*60_000,start+40*60_000);
    expect(registry.contextSummaries.pending("owner","session")).toEqual([]);
    work(start,start+60*60_000);
    expect(registry.contextSummaries.pending("owner","session")[0]).toMatchObject({startedAt:new Date(start).toISOString(),activeDurationMs:60*60_000});
  });
  it("rejects other principals, sessions and agents and never folds an unacknowledged user message",async()=>{
    const {registry,task,start,work}=await setup();
    registry.addUserMessage(task.id,"New instruction must remain visible");
    work(start,start+60*60_000);
    const [request]=registry.contextSummaries.pending("owner","session");
    expect(request).toMatchObject({fromSequence:1,throughSequence:1});
    expect(registry.contextSummaries.pending("other","session")).toEqual([]);
    expect(registry.contextSummaries.pending("owner","other-session")).toEqual([]);
    for(const [principal,session,agent] of [["other","session","agent"],["owner","other-session","agent"],["owner","session","other-agent"]]) {
      expect(()=>registry.contextSummaries.submit(task.id,request!.id,agent!,principal!,session!,"Summary")).toThrow(/owner/);
    }
    registry.contextSummaries.submit(task.id,request!.id,"agent","owner","session","Work continued; new instruction still awaits acknowledgement.");
    expect(()=>registry.contextSummaries.messages(task.id,request!.id,"other")).toThrow(/owner/);
    expect(registry.detail(task.id).messages.find(m=>m.role==="user")?.acknowledgedAt).toBeNull();
  });
  it("retains covered originals in both history and the summary after another page of messages",async()=>{
    const {registry,task,start,work}=await setup();
    registry.addAgentMessage(task.id,"Preserve this original","assistant","agent",undefined,"owner","session");
    work(start,start+60*60_000);
    const [request]=registry.contextSummaries.pending("owner","session");
    registry.contextSummaries.submit(task.id,request!.id,"agent","owner","session","Work completed.");
    for(let i=0;i<505;i++) registry.addAgentMessage(task.id,`Later ${i}`,"assistant","agent",undefined,"owner","session");
    expect(registry.listMessages({taskId:task.id,limit:500}).some(m=>m.content==="Preserve this original")).toBe(true);
    expect(registry.contextSummaries.messages(task.id,request!.id,"owner").some(m=>m.content==="Preserve this original")).toBe(true);
  });
  it("supports a time-only stage when no Task messages were written during the work",async()=>{
    const {registry,start,work}=await setup();
    work(start+1,start+1+60*60_000);
    expect(registry.contextSummaries.pending("owner","session")[0]).toMatchObject({fromSequence:null,throughSequence:null});
  });
  it("refuses a stale request when this same session becomes bound to two active Tasks",async()=>{
    const {registry,workspace,task,start,work}=await setup();
    work(start,start+60*60_000);
    const request=registry.contextSummaries.pending("owner","session")[0]!;
    registry.createTask({title:"Another work item",agentId:"agent",status:"running"},"owner",workspace,"agent","session");
    expect(registry.contextSummaries.pending("owner","session")).toEqual([]);
    expect(()=>registry.contextSummaries.submit(task.id,request.id,"agent","owner","session","Stale request")).toThrow(/owner/);
    expect(registry.contextSummaries.list(task.id)).toEqual([]);
  });
  it("keeps ordinary conversation readable when accumulated stage summaries exceed the detail budget",async()=>{
    const {registry,task,start,work}=await setup();
    let firstId="";
    for(let i=0;i<90;i++) {
      const stageStart=start+i*60*60_000;
      work(stageStart,stageStart+60*60_000);
      const request=registry.contextSummaries.pending("owner","session")[0]!;
      if(i===0) firstId=request.id;
      registry.contextSummaries.submit(task.id,request.id,"agent","owner","session",`${i}:`+"x".repeat(7990));
    }
    registry.addAgentMessage(task.id,"Latest ordinary progress remains readable","assistant","agent",undefined,"owner","session");
    const detail=registry.detail(task.id);
    expect(detail.messages.at(-1)?.content).toBe("Latest ordinary progress remains readable");
    expect(detail.contextSummariesTruncated).toBe(true);
    expect(detail.contextSummaries!.length).toBeLessThan(90);
    expect(Buffer.byteLength(JSON.stringify(detail,null,2),"utf8")).toBeLessThanOrEqual(MAX_TASK_DETAIL_BYTES);
    expect(registry.contextSummaries.get(task.id,firstId).content).toMatch(/^0:/);
    expect(registry.contextSummaries.messages(task.id,firstId,"owner").length).toBeGreaterThan(0);
  });
});
