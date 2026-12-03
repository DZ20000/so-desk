import { useQuery } from "@tanstack/react-query";
import type { DesktopDirectToolName, DesktopRuntimeState } from "../../../shared.js";
import { invokeTool } from "../../platform/bridge.js";
import { readRuntimeEpoch, readRuntimeState, runtimeScope, useRuntimeEpoch, useRuntimeState } from "../../state/runtime-state.js";
import { useActionLock, useFeatureState } from "../../state/feature-state.js";
import { queryClient, queryKeys, usePollingInterval } from "../../state/query.js";
import { useToolActivity } from "../../state/tool-activity.js";
import { DeveloperInputError } from "./models.js";
import { useT, type Translator } from "./messages.js";

export function workspaceDraftScope(state: DesktopRuntimeState | null): string {
  return JSON.stringify([state?.workspaceRoot ?? null, state?.activeDesktopWorkspace?.id ?? null]);
}
export function developerRuntimeScope(state: DesktopRuntimeState | null, epoch: number): string {
  return JSON.stringify([runtimeScope(state), epoch]);
}
export function useDeveloperContext(active: boolean) {
  const state = useRuntimeState();
  const epoch = useRuntimeEpoch();
  return { state, scope: developerRuntimeScope(state, epoch), draftScope: workspaceDraftScope(state), running: state?.phase === "running",
    interval: usePollingInterval(active && state?.phase === "running") };
}
export function useToolQuery<T>(name: DesktopDirectToolName, active: boolean, scope: string,
  input: Readonly<Record<string, unknown>> = {}, parts: readonly string[] = []) {
  const interval = usePollingInterval(active);
  return useQuery({ queryKey: queryKeys.feature(scope, name, ...parts), queryFn: () => invokeTool<T>(name, input),
    enabled: active && interval !== false, refetchInterval: interval, retry: false, networkMode: "always" });
}
export function useExternalRefresh(scope: string, prefix: string, stale?: () => void): void {
  useToolActivity([prefix], () => {
    stale?.();
    void queryClient.invalidateQueries({ queryKey: queryKeys.feature(scope),
      predicate: query => typeof query.queryKey[2] === "string" && query.queryKey[2].startsWith(prefix), refetchType: "active" });
  });
}
export function explainError(error: unknown, t: Translator): string {
  return error instanceof DeveloperInputError ? t(error.problem, error.values)
    : error instanceof Error ? error.message : String(error);
}
export function useDeveloperOperation(scope: string, name: string) {
  const t = useT();
  const lock = useActionLock("developer:" + scope + ":" + name);
  const [error, setError] = useFeatureState<string | null>("developer:" + scope + ":" + name + ":error", null);
  async function perform<R>(action: () => Promise<R>, accept?: (result: R) => void): Promise<void> {
    await lock.run(async () => {
      if (developerRuntimeScope(readRuntimeState(), readRuntimeEpoch()) !== scope || readRuntimeState()?.phase !== "running") {
        setError(t("runtimeStopped")); return;
      }
      setError(null);
      try {
        const result = await action();
        if (developerRuntimeScope(readRuntimeState(), readRuntimeEpoch()) === scope && readRuntimeState()?.phase === "running") accept?.(result);
      } catch (cause) {
        if (developerRuntimeScope(readRuntimeState(), readRuntimeEpoch()) === scope) setError(explainError(cause, t));
      }
    });
  }
  return { locked: lock.locked, error, setError, perform };
}
