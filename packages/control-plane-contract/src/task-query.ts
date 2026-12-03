import type { DesktopTaskArchiveFilter } from "./task-organization.js";
import type { DesktopTaskListItem, DesktopTaskStatus } from "./tasks.js";

export type TaskListDetail = "minimal" | "summary" | "full";
export type TaskSearchMode = "literal" | "related";

export interface TaskSearchMatch {
  readonly kind: TaskSearchMode;
  readonly matchedTerms: readonly string[];
  readonly unmatchedTerms: readonly string[];
}

export interface TaskListQuery {
  readonly offset?: number;
  readonly limit?: number;
  readonly archiveFilter?: DesktopTaskArchiveFilter;
  /** Literal AND terms by default; related mode segments natural-language words and reports partial matches. */
  readonly query?: string;
  readonly searchMode?: TaskSearchMode;
  readonly projectId?: string;
  readonly status?: DesktopTaskStatus;
  /** Inclusive ISO timestamps, filtering the task's updatedAt. */
  readonly updatedAfter?: string;
  readonly updatedBefore?: string;
  readonly detail?: TaskListDetail;
  /** "start" begins stable creation-order traversal; subsequent tokens retain this query. */
  readonly cursor?: string;
  readonly maxBytes?: number;
  readonly maxEstimatedTokens?: number;
}

export interface TaskSearchEvidence {
  readonly field: "title" | "summary" | "message";
  readonly term: string;
  readonly excerpt: string;
  readonly truncated: boolean;
  readonly messageSequence?: number;
  readonly sourceTaskId?: string;
}

export interface TaskQueryItem {
  readonly id: string;
  readonly title: string;
  readonly status: DesktopTaskStatus;
  readonly updatedAt: string;
  readonly summary?: string;
  readonly currentStep?: string;
  readonly matchEvidence?: readonly TaskSearchEvidence[];
  readonly searchMatch?: TaskSearchMatch;
  readonly category?: DesktopTaskListItem["category"];
  readonly source?: DesktopTaskListItem["source"];
  readonly archivedAt?: string | null;
  readonly mergedIntoTaskId?: string | null;
  readonly summaryPreview?: string;
  readonly progress?: DesktopTaskListItem["progress"];
  readonly agent?: DesktopTaskListItem["agent"];
  readonly latestReport?: DesktopTaskListItem["latestReport"];
  readonly lastActivityLabel?: string | null;
  readonly lastActivityAt?: string | null;
  readonly unreadUserMessageCount?: number;
  readonly coordinationPendingCount?: number;
  readonly messageCount?: number;
}

export interface TaskQueryProject {
  readonly id: string;
  readonly name: string;
  readonly root?: string;
  readonly tasks: readonly TaskQueryItem[];
}

export interface TaskListPage {
  readonly schemaVersion: "scr.task-workspace/v1";
  readonly generatedAt: string;
  readonly revision: number;
  readonly offset: number;
  /** Actual complete records in this response, which can be below the requested limit. */
  readonly limit: number;
  readonly totalTaskCount: number;
  readonly totalProjectCount: number;
  readonly nextOffset: number | null;
  readonly nextCursor: string | null;
  readonly order: "activity" | "created-desc";
  readonly detail: TaskListDetail;
  readonly projects: readonly TaskQueryProject[];
  readonly responseBudget: {
    readonly scope: "call-tool-result";
    readonly maxBytes: number;
    readonly maxEstimatedTokens: number;
    readonly tokenEstimate: "ceil(utf8Bytes / 3)";
  };
}
