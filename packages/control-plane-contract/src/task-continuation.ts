/** Trusted local control contract. These operations are not exposed as MCP tools. */
export interface TaskContinuationTarget {
  readonly kind: "chatgpt" | "codex";
  readonly threadId: string;
  readonly hostId: string | null;
}
export type TaskContinuationAvailability = "ready" | "not-running" | "unpaired" | "unknown";
export type TaskContinuationActivity = "busy" | "interrupted" | "idle" | "unknown";
export interface TaskContinuationTargetPage {
  readonly native: TaskContinuationAvailability;
  readonly targets: readonly {
    readonly target: TaskContinuationTarget;
    readonly title: string;
    readonly activity: TaskContinuationActivity;
    /** False means only an explicitly enabled, configured conditional fallback may bind this target. */
    readonly nativeRouteSupported?: boolean;
  }[];
  readonly nextCursor: string | null;
  readonly reason?: string;
}
export interface TaskContinuationListInput {
  readonly taskId: string;
  readonly kind: TaskContinuationTarget["kind"];
  readonly hostId?: string;
  readonly cursor?: string;
  readonly limit?: number;
}
export interface TaskContinuationBindInput {
  readonly taskId: string;
  readonly expectedGeneration: number;
  readonly target: TaskContinuationTarget;
  readonly allowAiwebFallback?: boolean;
}
export interface TaskContinuationUnbindInput {
  readonly taskId: string;
  readonly expectedGeneration: number;
}
export interface TaskContinuationRetryInput extends TaskContinuationUnbindInput {
  readonly userMessageId: string;
}
export interface TaskContinuationBinding {
  readonly generation: number;
  readonly target: TaskContinuationTarget;
  readonly principalId: string;
  readonly agentId: string;
  readonly workspaceRoot: string;
  readonly allowAiwebFallback: boolean;
  readonly boundAt: string;
}
export interface TaskContinuationReceipt {
  readonly attemptId: string;
  readonly target: TaskContinuationTarget;
  readonly acceptedAt: string;
  /** Transport acceptance does not acknowledge the user's task message. */
  readonly evidence: "native-verified-target-tool-success" | "aiweb-verified-job-manifest";
  readonly externalId?: string;
}
export interface TaskContinuationDispatch {
  readonly userMessageId: string;
  readonly sequence: number;
  readonly bindingGeneration: number;
  readonly status: "queued" | "claimed" | "accepted" | "definitelyNotSent" | "unknown" | "superseded";
  readonly attemptId: string | null;
  readonly attemptCount: number;
  readonly automaticChecks: number;
  readonly nextCheckAt: string | null;
  readonly reason: string | null;
  readonly transport: "native" | "aiweb" | null;
  readonly receipt: TaskContinuationReceipt | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}
export interface TaskContinuationStatus {
  readonly schemaVersion: "scr.task-continuation/v1";
  readonly taskId: string;
  readonly generation: number;
  readonly binding: TaskContinuationBinding | null;
  /** Binding/runtime eligibility, not an assertion that the native app is online. */
  readonly availability: "ready" | "unbound" | "stale" | "paused";
  readonly aiwebFallbackConfigured: boolean;
  readonly dispatches: readonly TaskContinuationDispatch[];
}

export interface TaskContinuationDesktopApi {
  readonly getTaskContinuation?: (taskId: string) => Promise<TaskContinuationStatus>;
  readonly listTaskContinuationTargets?: (input: TaskContinuationListInput) => Promise<TaskContinuationTargetPage>;
  readonly bindTaskContinuation?: (input: TaskContinuationBindInput) => Promise<TaskContinuationStatus>;
  readonly unbindTaskContinuation?: (input: TaskContinuationUnbindInput) => Promise<TaskContinuationStatus>;
  readonly retryTaskContinuation?: (input: TaskContinuationRetryInput) => Promise<TaskContinuationStatus>;
}
