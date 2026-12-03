import type { DesktopTaskStep } from "../../../shared.js";
import { validateTaskStepList } from "../../task-step-integrity.js";

export interface TaskPlanSource {
  readonly id: string;
  readonly steps?: readonly DesktopTaskStep[] | undefined;
}
export interface ResolvedTaskPlan {
  readonly loaded: boolean;
  readonly steps: readonly DesktopTaskStep[];
  readonly total: number;
  /** Successful and explicitly skipped steps are resolved; failure is still unresolved. */
  readonly resolved: number;
  readonly completed: number;
  readonly currentStep: DesktopTaskStep | null;
}

/** Task.progress is a separate self-report and never supplies this step-list denominator. */
export function resolveTaskPlan(task: Pick<TaskPlanSource, "steps">): ResolvedTaskPlan {
  if (task.steps === undefined) return { loaded: false, steps: [], total: 0, resolved: 0, completed: 0, currentStep: null };
  validateTaskStepList(task.steps);
  return {
    loaded: true, steps: task.steps, total: task.steps.length,
    resolved: task.steps.filter((step) => step.status === "succeeded" || step.status === "skipped").length,
    completed: task.steps.filter((step) => step.status === "succeeded").length,
    currentStep: task.steps.find((step) => step.status === "running") ?? null,
  };
}
