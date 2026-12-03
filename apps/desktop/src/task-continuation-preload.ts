import { ipcRenderer } from "electron";
import { createTaskContinuationApi } from "./task-continuation-api.js";
import { IPC_CHANNELS } from "./shared.js";

export function taskContinuationPreload() {
  const channels = {
    "tasks.continuation.read": IPC_CHANNELS.getTaskContinuation,
    "tasks.continuation.targets": IPC_CHANNELS.listTaskContinuationTargets,
    "tasks.continuation.bind": IPC_CHANNELS.bindTaskContinuation,
    "tasks.continuation.unbind": IPC_CHANNELS.unbindTaskContinuation,
    "tasks.continuation.retry": IPC_CHANNELS.retryTaskContinuation,
  } as const;
  return createTaskContinuationApi((method, input) => ipcRenderer.invoke(channels[method], input));
}
