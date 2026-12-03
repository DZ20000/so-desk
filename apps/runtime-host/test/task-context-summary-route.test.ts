import { expect, it, vi } from "vitest";
import type { ControlPlaneController } from "@sovereign/control-plane";
import { handleTaskControlRequest } from "../src/task-control-requests.js";

it("uses existing tasks.get for isolated archived originals and retains the ordinary detail route",()=>{
  const taskSummaryMessages=vi.fn(()=>({taskId:"task",summaryId:"stage",messages:[],nextAfterSequence:null}));
  const taskDetail=vi.fn(()=>({task:{id:"task"},messages:[]}));
  const active={taskSummaryMessages,taskDetail} as unknown as ControlPlaneController;
  const shell=vi.fn();
  const result=handleTaskControlRequest(active,"tasks.get",{taskId:"task",summaryId:"stage",afterSequence:12,messageLimit:20},shell);
  expect(taskSummaryMessages).toHaveBeenCalledWith("task","stage",12,20);
  expect(result).toMatchObject({taskId:"task",summaryId:"stage",messages:[],nextAfterSequence:null});
  expect(taskDetail).not.toHaveBeenCalled();
  handleTaskControlRequest(active,"tasks.get",{taskId:"task",beforeSequence:100,messageLimit:25},shell);
  expect(taskDetail).toHaveBeenCalledWith("task",25,100);
  expect(()=>handleTaskControlRequest(active,"tasks.get",{taskId:"task",summaryId:"stage",afterSequence:-1},shell)).toThrow(/cursor/);
  expect(shell).not.toHaveBeenCalled();
});
