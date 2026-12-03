import { useMutation, useQuery } from "@tanstack/react-query";
import type {
  DesktopTaskOrganizationCommand, DesktopTaskOrganizationResult,
} from "../../../shared.js";
import { desktopApi } from "../../platform/bridge.js";
import { queryClient, queryKeys } from "../../state/query.js";
import { readRuntimeEpoch, useRuntimeEpoch } from "../../state/runtime-state.js";
import { readInEpoch, taskDetailQueryKey, taskWorkspaceQueryKey } from "./queries.js";

type PreviewCommand = Extract<DesktopTaskOrganizationCommand, { readonly mode: "preview" }>;
type ApplyCommand = Extract<DesktopTaskOrganizationCommand, { readonly mode: "apply" }>;
import { useWorkspaceHistory, workspaceHistoryKey } from "./workspace-history-query.js";
export { WORKSPACE_HISTORY_PAGE_SIZE as ORGANIZATION_PAGE_SIZE } from "./workspace-history-query.js";
const previewKey = (epoch: number) => [...queryKeys.feature("task-organization", "preview"), epoch] as const;

export function supportsTaskOrganization(): boolean {
  return typeof desktopApi().organizeTasks === "function";
}

async function organize(input: DesktopTaskOrganizationCommand): Promise<DesktopTaskOrganizationResult> {
  const api = desktopApi();
  if (api.organizeTasks === undefined) throw new Error("Task organization is unavailable in this runtime.");
  return api.organizeTasks(input);
}

export function useOrganizationPreview(input: PreviewCommand | null) {
  const epoch = useRuntimeEpoch();
  return useQuery({
    queryKey: [...previewKey(epoch), input],
    enabled: input !== null && supportsTaskOrganization(),
    queryFn: ({ signal }) => readInEpoch({ epoch, signal }, () => organize(input!)),
  });
}

/** Each write names the reviewed records and versions. Writes are never retried or replayed. */
export function useTaskOrganizationMutation() {
  const epoch = useRuntimeEpoch();
  return useMutation({
    mutationFn: (input: ApplyCommand) => {
      if (epoch !== readRuntimeEpoch()) throw new Error("The runtime changed. Refresh before applying.");
      return organize(input);
    },
    onSuccess: async result => {
      if (epoch !== readRuntimeEpoch()) return;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: taskWorkspaceQueryKey(epoch) }),
        queryClient.invalidateQueries({ queryKey: previewKey(epoch) }),
        queryClient.invalidateQueries({ queryKey: workspaceHistoryKey(epoch) }),
        ...result.items.map(item => queryClient.invalidateQueries({ queryKey: taskDetailQueryKey(item.ref.taskId, epoch) })),
        ...(result.operation === "restore" ? [queryClient.invalidateQueries({ queryKey: ["tasks", "detail"] })] : []),
      ]);
    },
  });
}

export function useOrganizationWorkspace(archiveFilter: "archived" | "all", active: boolean) {
  return useWorkspaceHistory(archiveFilter, active && supportsTaskOrganization());
}
