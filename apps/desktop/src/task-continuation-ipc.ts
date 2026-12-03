import { ipcMain, type IpcMainInvokeEvent } from "electron";
import type { TaskContinuationBindInput, TaskContinuationDesktopApi, TaskContinuationListInput,
  TaskContinuationRetryInput, TaskContinuationUnbindInput } from "@sovereign/control-plane-contract";
import { IPC_CHANNELS } from "./shared.js";

interface TaskContinuationIpcController { taskContinuation(): Required<TaskContinuationDesktopApi>; }
export function registerTaskContinuationIpc(controller: TaskContinuationIpcController,
  assertTaskSender: (event: IpcMainInvokeEvent, taskId: string) => void,
  assertSender: (event: IpcMainInvokeEvent) => void): void {
  const api = controller.taskContinuation();
  const handlers: readonly [string, (input: Record<string, unknown> & { taskId: string }) => Promise<unknown>][] = [
    [IPC_CHANNELS.getTaskContinuation, input => api.getTaskContinuation(input.taskId)],
    [IPC_CHANNELS.listTaskContinuationTargets, input => api.listTaskContinuationTargets(input as unknown as TaskContinuationListInput)],
    [IPC_CHANNELS.bindTaskContinuation, input => api.bindTaskContinuation(input as unknown as TaskContinuationBindInput)],
    [IPC_CHANNELS.unbindTaskContinuation, input => api.unbindTaskContinuation(input as unknown as TaskContinuationUnbindInput)],
    [IPC_CHANNELS.retryTaskContinuation, input => api.retryTaskContinuation(input as unknown as TaskContinuationRetryInput)],
  ];
  for (const [channel, handle] of handlers) ipcMain.handle(channel, async (event, value: unknown) => {
    assertSender(event);
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Task continuation parameters are invalid.");
    const input = value as Record<string, unknown>;
    if (typeof input.taskId !== "string" || input.taskId.length === 0 || input.taskId.length > 128) throw new Error("Task id is invalid.");
    assertTaskSender(event, input.taskId);
    return await handle({ ...input, taskId: input.taskId });
  });
}
