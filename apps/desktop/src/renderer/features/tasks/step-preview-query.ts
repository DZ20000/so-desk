import { useQuery } from "@tanstack/react-query";
import { readRuntimeEpoch, useRuntimeEpoch } from "../../state/runtime-state.js";
import { readTaskPlanPreview } from "./queries.js";
import { resolveTaskPlan, type TaskPlanSource } from "./resolved-plan.js";

export function taskPlanPreviewQueryKey(taskId: string, epoch = readRuntimeEpoch()) {
  return ["tasks", "plan-preview", epoch, taskId] as const;
}

/** Hover/focus enables one bounded read; neither polling nor the 300-message detail key is used. */
export function useTaskPlanPreview(task: TaskPlanSource, active: boolean) {
  const epoch = useRuntimeEpoch();
  const provided = resolveTaskPlan(task);
  const query = useQuery({
    queryKey: taskPlanPreviewQueryKey(task.id, epoch),
    queryFn: ({ signal }) => readTaskPlanPreview(task.id, { epoch, signal }),
    enabled: active && !provided.loaded,
    staleTime: 0,
    refetchInterval: false,
    refetchOnMount: false,
  });
  const plan = provided.loaded ? provided : resolveTaskPlan(query.data ?? {});
  return {
    plan,
    loading: active && !plan.loaded && !query.isError,
    failed: active && !provided.loaded && query.isError,
    retry: () => { if (active && !provided.loaded) void query.refetch(); },
  };
}
