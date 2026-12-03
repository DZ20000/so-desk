import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { DesktopRunRecord, DesktopRunSummary } from "../../shared.js";
import { desktopApi } from "../platform/bridge.js";
import { queryClient, queryKeys, usePollingInterval } from "./query.js";
import { readRuntimeEpoch, runtimeScope, useRuntimeEpoch, useRuntimeState } from "./runtime-state.js";

const DEFAULT_RUN_LIMIT = 100;
const RUN_READ_TIMEOUT_MS = 10_000;

/** Detail IDs may reappear after a runtime replacement; cached output must not cross that boundary. */
export function runQueryKey(runId: string, epoch = readRuntimeEpoch()) {
  return [...queryKeys.run(runId), epoch] as const;
}

function assertEpoch(epoch: number): void {
  if (epoch !== readRuntimeEpoch()) throw new Error("The runtime changed before the run result could be accepted.");
}
function assertRunIdentity(runId: string, record: DesktopRunRecord): void {
  if (record.id !== runId) throw new Error("The returned run ID does not match the requested run.");
}

/** IPC cannot abort the host read, but an abandoned or timed-out result never enters the cache. */
async function readRunData<T>(epoch: number, signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  signal.throwIfAborted(); assertEpoch(epoch);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const interrupted = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("Run data read timed out.")), RUN_READ_TIMEOUT_MS);
    onAbort = () => reject(signal.reason ?? new DOMException("Run data read was cancelled.", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const value = await Promise.race([read(), interrupted]);
    signal.throwIfAborted(); assertEpoch(epoch);
    return value;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
  }
}

/** Run history for the current workspace and lifecycle; hidden retained pages do not fetch or poll. */
export function useRuns(options: { active: boolean; limit?: number | undefined }): UseQueryResult<readonly DesktopRunSummary[]> {
  const scope = runtimeScope(useRuntimeState());
  const epoch = useRuntimeEpoch();
  const interval = usePollingInterval(options.active);
  const limit = options.limit ?? DEFAULT_RUN_LIMIT;
  return useQuery({
    queryKey: [...queryKeys.runs(scope), limit, epoch],
    queryFn: ({ signal }) => readRunData(epoch, signal, () => desktopApi().getRuns(limit)),
    refetchInterval: interval,
    enabled: options.active,
  });
}

/** One validated run and bounded output. Opening a run never starts or re-runs it. */
export function useRun(runId: string | null, options: { active: boolean }): UseQueryResult<DesktopRunRecord> {
  const epoch = useRuntimeEpoch();
  const interval = usePollingInterval(options.active && runId !== null);
  return useQuery({
    queryKey: runQueryKey(runId ?? "none", epoch),
    queryFn: async ({ signal }) => {
      const record = await readRunData(epoch, signal, () => desktopApi().getRun(runId!));
      assertRunIdentity(runId!, record);
      return record;
    },
    enabled: runId !== null && options.active,
    refetchInterval: interval,
  });
}

/** Python and workflow starts call this so the run list includes the new run. */
export async function invalidateRuns(): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: ["runs"] });
}

/** Explicit cancellation is sent once; a late or mismatched acknowledgement cannot change another run. */
export async function cancelRunRequest(runId: string): Promise<DesktopRunRecord> {
  const epoch = readRuntimeEpoch();
  const record = await desktopApi().cancelRun(runId);
  assertEpoch(epoch);
  assertRunIdentity(runId, record);
  const key = runQueryKey(runId, epoch);
  // A read dispatched before cancellation cannot later roll the acknowledgement back.
  await queryClient.cancelQueries({ queryKey: key, exact: true });
  assertEpoch(epoch);
  queryClient.setQueryData(key, record);
  void invalidateRuns();
  return record;
}
