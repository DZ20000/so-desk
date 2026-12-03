import { useQuery } from "@tanstack/react-query";
import type { DesktopApprovalOpenResult, DesktopPendingApproval } from "../../shared.js";
import { desktopApi } from "../platform/bridge.js";
import { queryClient, queryKeys, usePollingInterval } from "./query.js";

/**
 * Pending approvals shared by the shell strip, the sidebar badge, Overview and the approval center.
 * `approvals` is null before the first read; `available === false` means the read failed, which is
 * not the same as having no requests.
 */
export function usePendingApprovals(options: { readonly active?: boolean | undefined; readonly owner?: boolean | undefined } = {}): {
  approvals: readonly DesktopPendingApproval[] | null;
  available: boolean | null;
  refresh(): Promise<void>;
} {
  const active = options.active ?? true;
  // The shell is the single polling owner; pages share its cache, so hidden keep-mounted pages add no timers.
  const interval = usePollingInterval(active && options.owner === true);
  const query = useQuery({
    queryKey: queryKeys.approvals,
    queryFn: () => desktopApi().getApprovals(),
    enabled: active,
    refetchInterval: interval,
  });
  return {
    approvals: query.data ?? null,
    available: query.isError ? false : query.isSuccess ? true : null,
    refresh: async () => { await queryClient.invalidateQueries({ queryKey: queryKeys.approvals }); },
  };
}

/** Opens or focuses the trusted approval window. The main window never decides a request. */
export async function openApprovalRequest(requestId: string): Promise<DesktopApprovalOpenResult> {
  try {
    return await desktopApi().openApproval(requestId);
  } finally {
    void queryClient.invalidateQueries({ queryKey: queryKeys.approvals });
  }
}

/** Live (unexpired) requests only; queued requests stay listed but are not actionable. */
export function activeApprovalCount(approvals: readonly DesktopPendingApproval[] | null, now: number = Date.now()): number {
  return (approvals ?? []).filter((request) => Date.parse(request.expiresAt) > now).length;
}
