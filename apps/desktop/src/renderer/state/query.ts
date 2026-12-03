import { QueryClient } from "@tanstack/react-query";
import { useDocumentVisible } from "./store.js";
import { useUiSettings } from "./ui-settings.js";

/**
 * Local IPC is not a network: queries run regardless of browser online state, nothing retries,
 * nothing is persisted or replayed, and focus or reconnect events never trigger work.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      networkMode: "always",
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchIntervalInBackground: false,
      staleTime: 0,
      gcTime: 5 * 60_000,
    },
    mutations: { networkMode: "always", retry: false },
  },
});

export const queryKeys = {
  runtimeState: ["runtime", "state"] as const,
  tasksWorkspace: (scope: string) => ["tasks", "workspace", scope] as const,
  taskDetail: (taskId: string) => ["tasks", "detail", taskId] as const,
  taskCoordination: (taskId: string) => ["tasks", "coordination", taskId] as const,
  runs: (scope: string) => ["runs", "list", scope] as const,
  run: (runId: string) => ["runs", "detail", runId] as const,
  approvals: ["approvals", "pending"] as const,
  audit: (limit: number) => ["audit", "receipts", limit] as const,
  gemini: ["connections", "gemini"] as const,
  hostStartup: ["host", "startup"] as const,
  feature: (scope: string, ...parts: readonly (string | number)[]) => ["feature", scope, ...parts] as const,
};

/** Polling period for an active, visible surface; `false` stops polling. */
export function usePollingInterval(active: boolean, fastMs?: number): number | false {
  const visible = useDocumentVisible();
  const { saved } = useUiSettings();
  if (!active || !visible) return false;
  return fastMs !== undefined ? Math.min(fastMs, saved.refreshIntervalMs) : saved.refreshIntervalMs;
}
