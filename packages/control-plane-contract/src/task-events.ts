import type { DesktopTaskProgress, DesktopTaskStatus } from "./tasks.js";

export const TASK_EVENT_CONDITIONS = ["messages", "status", "progress", "activity", "coordination"] as const;
export type TaskEventCondition = (typeof TASK_EVENT_CONDITIONS)[number];
export interface TaskEventsWaitInput {
  readonly taskId: string;
  readonly afterCursor?: string;
  readonly conditions?: readonly TaskEventCondition[];
  readonly timeoutMs?: number;
}
/** Metadata only. Message bodies and acknowledgements stay in the existing inbox. */
export interface TaskEventSnapshot {
  readonly status: DesktopTaskStatus;
  readonly currentStep: string;
  readonly progress: DesktopTaskProgress;
  readonly stepsRevision: string;
  readonly lastUserSequence: number;
  readonly lastAgentSequence: number;
  readonly messageSequence: number;
  readonly coordinationPendingCount: number;
  readonly coordinationLastOrdinal: number;
  readonly activityAt: string | null;
}
export interface TaskEventsWaitResult {
  readonly schemaVersion: "scr.task-events/v1";
  readonly taskId: string;
  readonly cursor: string;
  readonly reason: "snapshot" | "changed" | "timeout" | "resync";
  readonly changed: readonly TaskEventCondition[];
  readonly snapshot: TaskEventSnapshot;
  readonly generatedAt: string;
}
