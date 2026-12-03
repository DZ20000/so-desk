import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import type { TaskContinuationStatus } from "@sovereign/control-plane-contract";
import { desktopApi } from "../../platform/bridge.js";
import { queryClient, usePollingInterval } from "../../state/query.js";
import { readRuntimeEpoch, useRuntimeEpoch } from "../../state/runtime-state.js";
import { readInEpoch } from "./queries.js";

export { continuationTargetKey, validateContinuationTargets, validateContinuationStatus } from "./continuation-integrity.js";
import { validateContinuationStatus } from "./continuation-integrity.js";

export interface TaskContinuationView {
  readonly taskId: string;
  readonly epoch: number;
  readonly supported: boolean;
  readonly active: boolean;
  readonly status: TaskContinuationStatus | null;
  readonly loading: boolean;
  readonly failed: boolean;
  refresh(): Promise<TaskContinuationStatus | null>;
  change(operation: () => Promise<TaskContinuationStatus>): Promise<void>;
}

/** Reads share one cache; only a pending delivery polls, and no read ever retries a send. */
export function useTaskContinuation(taskId: string, options: { active: boolean; formal: boolean; revision: string }): TaskContinuationView {
  const api = desktopApi();
  const supported = options.formal && api.getTaskContinuation !== undefined && api.listTaskContinuationTargets !== undefined &&
    api.bindTaskContinuation !== undefined && api.unbindTaskContinuation !== undefined && api.retryTaskContinuation !== undefined;
  const epoch = useRuntimeEpoch();
  const key = ["tasks", "continuation", taskId, epoch] as const;
  const enabled = supported && options.active && options.formal;
  const interval = usePollingInterval(enabled, 2000);
  const query = useQuery({
    queryKey: key,
    enabled,
    queryFn: async ({ signal }) => validateContinuationStatus(taskId,
      await readInEpoch({ epoch, signal }, () => api.getTaskContinuation!(taskId))),
    refetchInterval: current => current.state.data?.dispatches.some(item =>
      item.status === "queued" || item.status === "claimed" || item.status === "definitelyNotSent" && item.nextCheckAt !== null) ? interval : false,
  });
  const previous = useRef({ taskId, epoch, enabled, revision: options.revision });
  useEffect(() => {
    const old = previous.current;
    previous.current = { taskId, epoch, enabled, revision: options.revision };
    if (enabled && old.enabled && old.taskId === taskId && old.epoch === epoch && old.revision !== options.revision) {
      void query.refetch();
    }
  }, [taskId, epoch, enabled, options.revision, query.refetch]);
  const refresh = async (): Promise<TaskContinuationStatus | null> => {
    if (!enabled) return null;
    const result = await query.refetch({ throwOnError: true });
    return result.data ?? null;
  };
  return {
    taskId, epoch, supported, active: options.active, status: query.data ?? null, loading: enabled && query.isPending, failed: query.isError,
    refresh,
    async change(operation) {
      await queryClient.cancelQueries({ queryKey: key, exact: true });
      if (readRuntimeEpoch() !== epoch) throw new Error("The runtime changed before the local operation.");
      try {
        const next = validateContinuationStatus(taskId, await operation());
        await queryClient.cancelQueries({ queryKey: key, exact: true });
        if (readRuntimeEpoch() !== epoch) throw new Error("The runtime changed during the local operation.");
        queryClient.setQueryData(key, next);
      } catch (error) {
        // A failed write response is uncertain. Read its state; never repeat the write.
        if (readRuntimeEpoch() === epoch) await refresh().catch(() => null);
        throw error;
      }
    },
  };
}
