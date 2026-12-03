import type { DesktopTaskStatus } from "./tasks.js";

export type DesktopTaskArchiveFilter = "unarchived" | "archived" | "all";

export interface TaskOrganizationRef {
  readonly taskId: string;
  readonly expectedUpdatedAt: string;
}

export type DesktopTaskOrganizationCommand =
  | { readonly mode: "preview"; readonly operation: "archive"; readonly projectId: string; readonly taskIds?: readonly string[] }
  | { readonly mode: "preview"; readonly operation: "restore"; readonly projectId: string; readonly taskIds: readonly string[] }
  | { readonly mode: "preview"; readonly operation: "link" | "merge"; readonly projectId: string; readonly taskIds: readonly [string]; readonly targetTaskId: string }
  | { readonly mode: "apply"; readonly operation: "archive" | "restore"; readonly projectId: string; readonly tasks: readonly TaskOrganizationRef[] }
  | { readonly mode: "apply"; readonly operation: "link" | "merge"; readonly projectId: string; readonly tasks: readonly [TaskOrganizationRef]; readonly target: TaskOrganizationRef };

export interface TaskOrganizationItem {
  readonly ref: TaskOrganizationRef;
  readonly title: string;
  readonly status: DesktopTaskStatus;
  readonly archivedAt: string | null;
  readonly mergedIntoTaskId: string | null;
  readonly agentId: string | null;
  readonly agentName: string | null;
  readonly eligible: boolean;
  readonly reasons: readonly string[];
}

export interface DesktopTaskOrganizationResult {
  readonly schemaVersion: "scr.task-organization/v1";
  readonly mode: "preview" | "apply";
  readonly operation: "archive" | "restore" | "link" | "merge";
  readonly projectId: string;
  readonly observedAt: string;
  readonly examinedTaskCount: number;
  /** Source tasks only; a merge also advances the explicitly confirmed target version. */
  readonly eligibleTaskIds: readonly string[];
  readonly appliedTaskIds: readonly string[];
  /** A link or merge preview includes source and target, in that order, with both CAS references. */
  readonly items: readonly TaskOrganizationItem[];
}
