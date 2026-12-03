import type { DesktopRuntimeCutoverStatus } from "@sovereign/control-plane-contract";
export function handleMaintenanceWorkerRequest(input: unknown, context: {
  readonly userDataPath: string;
  readonly parentPid: number;
  readonly status: () => DesktopRuntimeCutoverStatus;
  readonly connectionIntent: () => "resume" | "stopped";
  readonly assertResourceIdle: () => void;
}): Promise<{ readonly protocol: string; readonly transactionId: string; readonly generation: number; readonly phase: string }
  | { readonly requested: boolean; readonly transactionId?: string; readonly generation?: number; readonly processId?: number }>;
