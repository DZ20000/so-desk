import { useSyncExternalStore, type ReactElement } from "react";
import { Button } from "../../ui/index.js";
import { taskMessageBatches } from "./domain/index.js";
import { useBatchSendT } from "./batch-send-messages.js";
import { openTaskBatchDialog } from "./batch-send-ui.js";
import type { TaskEntry } from "./queries.js";

export function useTaskBatchSnapshot() {
  return useSyncExternalStore(taskMessageBatches.subscribe, taskMessageBatches.get, taskMessageBatches.get);
}
/** Hidden while there is nothing to send to and no earlier batch result to reopen. */
export function BatchTaskSend({ entries }: { readonly entries: readonly TaskEntry[] }): ReactElement | null {
  const t = useBatchSendT();
  const { batch } = useTaskBatchSnapshot();
  if (entries.length === 0 && batch === null) return null;
  return <Button size="sm" variant="ghost" data-testid="task-batch-open"
    onPress={() => openTaskBatchDialog(entries.map(entry => entry.task.id))}>
    {t(batch === null ? "open" : "resume")}
  </Button>;
}
