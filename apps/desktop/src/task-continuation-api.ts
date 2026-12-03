import type { TaskContinuationDesktopApi, TaskContinuationStatus, TaskContinuationTargetPage } from "@sovereign/control-plane-contract";

export type TaskContinuationMethod = "tasks.continuation.read" | "tasks.continuation.targets" |
  "tasks.continuation.bind" | "tasks.continuation.unbind" | "tasks.continuation.retry";

/** Shared local transport facade. It adds no tools to the external MCP catalog. */
export function createTaskContinuationApi(call: (method: TaskContinuationMethod, params: Readonly<Record<string, unknown>>) => Promise<unknown>):
  Required<TaskContinuationDesktopApi> {
  return {
    getTaskContinuation: taskId => call("tasks.continuation.read", { taskId }) as Promise<TaskContinuationStatus>,
    listTaskContinuationTargets: input => call("tasks.continuation.targets", { ...input }) as Promise<TaskContinuationTargetPage>,
    bindTaskContinuation: input => call("tasks.continuation.bind", { ...input }) as Promise<TaskContinuationStatus>,
    unbindTaskContinuation: input => call("tasks.continuation.unbind", { ...input }) as Promise<TaskContinuationStatus>,
    retryTaskContinuation: input => call("tasks.continuation.retry", { ...input }) as Promise<TaskContinuationStatus>,
  };
}
