import { queryClient, queryKeys } from "../../state/query.js";
import type { TaskMessageSendResult } from "./domain/index.js";
import { boostTaskPolling, refreshTaskWorkspace } from "./queries.js";
import { noteOwnMessage } from "./unread.js";

/**
 * A write result refreshes only the task it was captured for. It never changes the selected task
 * and never overwrites the task summary with the write response.
 */
export function afterTaskWrite(result: TaskMessageSendResult): void {
  if (result.kind !== "saved" && result.kind !== "uncertain") return;
  boostTaskPolling(result.taskId);
  void queryClient.invalidateQueries({ queryKey: queryKeys.taskDetail(result.taskId) });
  void refreshTaskWorkspace();
  if (result.kind === "saved") noteOwnMessage(result.taskId);
}
