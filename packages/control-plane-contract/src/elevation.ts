/** A finite, immutable plan, not an unrestricted elevated shell or a filesystem sandbox. */
export interface ElevationStep {
  readonly id: string;
  readonly label: string;
  readonly kind: "privilege-check" | "service-query" | "service-restart" | "powershell";
  readonly serviceName?: string;
  readonly script?: string;
  readonly timeoutMs: number;
}

export interface ElevationPlan {
  readonly v: 1;
  readonly requestId: string;
  readonly taskId: string;
  readonly taskTitle: string;
  readonly reason: string;
  readonly cwd: string;
  readonly expiresAt: string;
  readonly grantMinutes: number;
  readonly steps: readonly ElevationStep[];
}

export type ElevationPhase =
  | "pending" | "awaiting-uac" | "running" | "revoking"
  | "succeeded" | "failed" | "denied" | "cancelled" | "expired" | "outcome-unknown";

export interface ElevatedStepResult {
  readonly stepId: string;
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
  readonly elevated: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly outputTruncated: boolean;
  readonly durationMs: number;
}

/** Display/evidence only. None of these values is a transferable execution credential. */
export interface ElevationRequestView {
  readonly id: string;
  readonly taskId: string;
  readonly taskTitle: string;
  readonly reason: string;
  readonly planSha256: string;
  readonly phase: ElevationPhase;
  readonly requestedAt: string;
  readonly expiresAt: string;
  readonly grantExpiresAt: string | null;
  readonly approvedMode: "once" | "plan" | "task" | null;
  readonly taskAuthorizationActive?: boolean;
  readonly stepCount: number;
  readonly approvedStepCount: number;
  readonly completedStepCount: number;
  readonly currentStep: string | null;
  readonly error: string | null;
  readonly results: readonly ElevatedStepResult[];
}
