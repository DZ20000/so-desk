import type { DesktopTaskWorkspaceSearch } from "@sovereign/control-plane-contract";
import { TaskParticipants } from "./task-participants.js";
import { taskProjectLocation } from "./task-project-location.js";
import { TaskExecutions, type NativeTaskTurnEvent } from "./task-executions.js";
import { TaskOrganization } from "./task-organization.js";
import { TaskMergedHistory } from "./task-merged-history.js";
import { readTaskDetail, readTaskMessages } from "./task-history-reader.js";
import { taskWorkspacePage } from "./task-workspace-pages.js";
import { taskMcpQuery } from "./task-mcp-query.js";
import { TaskOperatorInbox } from "./task-operator-inbox.js";
import { TaskContinuationStore } from "./task-continuation-store.js";
import { TaskRelatedConversations } from "./task-related-conversations.js";
import { prepareReplyImages } from "./task-reply-images.js";
import { TaskReplyStore, taskReplyBlocksSchema, replyImageIds } from "./task-reply.js";
import { TaskUserMessages } from "./task-user-messages.js";
import { TaskEvents } from "./task-events.js";
import { taskMessagePage } from "./task-message-pages.js";
import type { TaskEventsWaitInput } from "@sovereign/control-plane-contract";
import { TaskStatementCache } from "./task-statement-cache.js";
import { TaskContextSummaries } from "./task-context-summaries.js";
import { createHash, randomUUID } from "node:crypto";

import { basename, resolve } from "node:path";
import { TaskAttachmentStore } from "./task-attachment-store.js";
import { appendTaskMessage } from "./task-message-writer.js";
import { recordTaskBusinessActivity, taskBusinessActivityLabel, taskMessageActivityLabel } from "./task-business-activity.js";
import { DatabaseSync } from "node:sqlite";
import type {
  DesktopTaskArchiveFilter,
  TaskListQuery,
  TaskListPage,
  DesktopTaskOrganizationCommand,
  DesktopTaskOrganizationResult,
  DesktopTaskClaimInput,
  DesktopTaskCreateInput,
  DesktopTaskDetail,
  DesktopTaskRelatedConversationInput,
  DesktopTaskAttachmentReference,
  DesktopTaskUserMessageWithAttachmentsInput,
  DesktopTaskHeartbeatInput,
  DesktopTaskHeartbeatResult,
  DesktopTaskInbox,
  DesktopTaskMessage,
  DesktopTaskMessageListInput,
  DesktopTaskMessageRole,
  DesktopTaskSource,
  DesktopTaskSummary,
  DesktopTaskUnassignInput,
  DesktopTaskUpdateInput,
  DesktopTaskWorkspaceSnapshot,
} from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";
import { requireCurrentTaskAgent } from "./task-agent-ownership.js";
import { TaskCoordinationStore } from "./task-coordination-store.js";
import { taskRegistryProjection } from "./task-registry-projection.js";
import { initializeTaskHistory } from "./task-history-migration.js";
import {
  TaskSessionLeaseStore,
  taskSessionId,
} from "./task-session-leases.js";
import {
  MAX_PROJECTS,
  MAX_TASKS_PER_PROJECT,
  MAX_TOTAL_TASKS,
  MAX_MESSAGES,
  TASK_MUTATION_MESSAGE_WINDOW,
  DEFAULT_TASK_SNAPSHOT_LIMIT,
  MAX_TASK_DETAIL_BYTES,
  ACTIVE_TASK_STATUSES,
  ATTENTION_TASK_STATUSES,
  TERMINAL_TASK_STATUSES,
  type ProjectRow,
  type TaskRow,
  type MessageRow,
  type TaskRegistryOptions,
  type TaskActivityStartInput,
  boundedText,
  requiredText,
  normalizeRoot,
  existingDirectoryRoot,
  projectWithinWorkspace,
  assertProjectWithinWorkspace,
  isoNow,
  validCategory,
  validStatus,
  messageSequenceValue,
  normalizedProgress,
  normalizeSteps,
  taskFromRow,
  compactPreview,
  messageFromRow,
  categoryFromTool,
} from "./task-registry-model.js";
import { initializeTaskRegistrySchema } from "./task-registry-schema.js";
import {
  assertTaskTerminalExecutionSucceeded,
  recordTaskToolExecutionCompletion,
  recordTaskToolExecutionStart,
  type TaskToolExecutionCompletionEvidence,
} from "./task-tool-execution-evidence.js";

export { defaultTaskDatabasePath } from "./task-registry-model.js";
export type { TaskRegistryOptions, TaskActivityStartInput } from "./task-registry-model.js";
export type { TaskToolExecutionCompletionEvidence } from "./task-tool-execution-evidence.js";

export class TaskRegistry {
  readonly contextSummaries: TaskContextSummaries;
  readonly #database: DatabaseSync;
  readonly #statements: TaskStatementCache;
  readonly #attachments: TaskAttachmentStore;
  readonly #sessionLeases: TaskSessionLeaseStore;
  readonly #participants: TaskParticipants;
  readonly #executions: TaskExecutions;
  readonly #operatorInbox: TaskOperatorInbox;
  readonly #organization: TaskOrganization;
  readonly #history: TaskMergedHistory;
  readonly #coordinationStore: TaskCoordinationStore;
  readonly #events: TaskEvents;
  readonly #continuations: TaskContinuationStore;
  readonly #relatedConversations: TaskRelatedConversations;
  readonly #userMessages: TaskUserMessages;
  readonly #onChanged: (() => void) | undefined;
  #closed = false;
  #revision = 0;

  constructor(options: TaskRegistryOptions) {
    this.#onChanged = options.onChanged;
    this.#database = new DatabaseSync(resolve(options.databasePath));
    this.#statements = new TaskStatementCache(this.#database);
    this.#operatorInbox = new TaskOperatorInbox(this.#statements);
    try {
      initializeTaskRegistrySchema(this.#database);
      this.#relatedConversations = new TaskRelatedConversations(this.#database, this.#statements);
      this.#transaction(() => this.#relatedConversations.backfillVerifiedNotes());
      this.#attachments = new TaskAttachmentStore(this.#database, taskId => this.requiredTask(taskId));
      initializeTaskHistory(this.#database);
      this.#history = new TaskMergedHistory(this.#statements);
      this.#sessionLeases = new TaskSessionLeaseStore(this.#database, { isParticipantAuthorized: input => this.#participants.isGrantedIdentity(input) });
      this.#participants = new TaskParticipants(this.#database, this.#sessionLeases, {
        task: id => this.requiredTask(id), transaction: action => this.#transaction(action), changed: () => this.#changed(),
        audit: (id, content, now) => { this.#appendMessage(id, "system", content, null, null, now); },
      });
      this.#executions = new TaskExecutions(this.#database, this.#sessionLeases);
      this.contextSummaries = new TaskContextSummaries(this.#database, this.#sessionLeases, () => this.#changed());
      this.#coordinationStore = new TaskCoordinationStore(this.#database, {
        onChanged: () => this.#changed(),
        sessionLeases: this.#sessionLeases,
        resolveAttachments: (id, ids, principal) => this.#attachments.publishedReferences(id, ids, principal),
      });
      this.#events = new TaskEvents(this.#database, (id, principal) => this.taskForPrincipal(id, principal));
      this.#continuations = new TaskContinuationStore(this.#database, id => this.requiredTask(id), () => this.#changed(), this.#relatedConversations);
      this.#userMessages = new TaskUserMessages({
        task: id => this.requiredTask(id), transaction: action => this.#transaction(action),
        append: (id, content, now, attachments, requestId) => this.#appendMessage(id, "user", content, null, null, now, attachments, requestId),
        touchProject: (id, now) => this.#touchProject(id, now), changed: () => this.#changed(),
        message: (id, messageId) => this.#history.message(id, messageId),
        detail: (id, limit) => this.detail(id, limit), attachments: this.#attachments, continuation: this.#continuations,
        replies: new TaskReplyStore(this.#database, (id, source) => this.#history.includes(id, source)),
      });
      this.#organization = new TaskOrganization(this.#statements, {
        history: this.#history,
        appendMergeContext: (source, target, now) => { this.#appendMessage(target.id, "system",
          "Merged Task context:\n" + JSON.stringify({ taskId: source.id, title: source.title, summary: source.summary,
            currentStep: source.currentStep, progress: source.progress, steps: source.steps, agent: source.agent }, null, 2), null, null, now); },
        task: id => this.requiredTask(id), transaction: action => this.#transaction(action),
        changed: () => this.#changed(), touchProject: (id, now) => this.#touchProject(id, now),
      });
    } catch (error) {
      try {
        this.#database.close();
      } catch {
        // Preserve the initialization error; the unopened Registry is unusable.
      }
      this.#closed = true;
      throw error;
    }
  }

  get eventWaiterCount(): number { return this.#events.waiterCount; }
  waitForEvents(input: TaskEventsWaitInput, principalId: string, signal?: AbortSignal) {
    return this.#events.wait(input, principalId, signal);
  }

  organizeTasks(input: DesktopTaskOrganizationCommand, hasActiveWork: (taskId: string) => boolean = () => false): DesktopTaskOrganizationResult {
    return this.#organization.run(input, hasActiveWork);
  }

  attachmentStore(): TaskAttachmentStore { return this.#attachments; }
  participantStore(): TaskParticipants { return this.#participants; }
  continuationStore(): TaskContinuationStore { return this.#continuations; }

  coordinationStore(): TaskCoordinationStore { return this.#coordinationStore; }
  coordinationInbox(...args: Parameters<TaskCoordinationStore["operatorInboxForTask"]>) { return this.#coordinationStore.operatorInboxForTask(...args); }

  touchSessionActivity(principalId: string, sessionId: string | null, observedAt?: string): readonly string[] {
    if (sessionId === null) return [];
    const normalizedPrincipal = requiredText(principalId, "Principal id", 160);
    let touched: readonly string[] = [];
    this.#transaction(() => {
      touched = this.#sessionLeases.touchSession(
        normalizedPrincipal,
        sessionId,
        observedAt,
      );
      this.#executions.touchActiveSession(normalizedPrincipal, sessionId, observedAt ?? isoNow());
    });
    if (touched.length > 0) this.#changed();
    return touched;
  }

  closeSession(
    principalId: string,
    sessionId: string,
    reason: string,
    observedAt?: string,
  ): readonly string[] {
    const normalizedPrincipal = requiredText(principalId, "Principal id", 160);
    const normalizedReason = requiredText(reason, "Session close reason", 240);
    const now = observedAt ?? isoNow();
    let closed: readonly string[] = [];
    this.#transaction(() => {
      closed = this.#sessionLeases.closeSession({
        principalId: normalizedPrincipal,
        sessionId,
        observedAt: now,
        reason: normalizedReason,
      });
      this.#executions.closeSession(normalizedPrincipal, sessionId, now);
      closed = [...new Set([...closed, ...this.#participants.closeSession(normalizedPrincipal, sessionId, now)])];
    });
    if (closed.length > 0) this.#changed();
    return closed;
  }


  sweepExpiredSessionLeases(observedAt = isoNow()): readonly string[] {
    if (this.#executions.sweep(observedAt)) this.#changed();
    return this.#sessionLeases.expiredOwnedTasks(observedAt);
  }

  /** Host-only entry point: heartbeat and Task tools cannot manufacture native turn evidence. */
  observeNativeTaskTurn(event: NativeTaskTurnEvent, principalId: string, sessionId: string): void {
    const task = this.taskForPrincipal(event.taskId, principalId);
    this.#transaction(() => this.#executions.nativeTurn(task, sessionId, event));
    this.#changed();
  }

  #touchTaskSession(
    task: DesktopTaskSummary,
    sessionId: string | null | undefined,
    observedAt?: string,
  ): void {
    if (
      task.agent.id === null ||
      task.agent.principalId === null ||
      TERMINAL_TASK_STATUSES.has(task.status)
    ) {
      return;
    }
    this.#participants.assertOwnerTransport(task.id, { principalId: task.agent.principalId, sessionId });
    const normalizedSessionId = taskSessionId(
      sessionId,
      task.id,
      task.agent.id,
      task.agent.principalId,
    );
    this.#sessionLeases.touchTask({
      taskId: task.id,
      sessionId: normalizedSessionId,
      legacy: sessionId === null || sessionId === undefined,
      agentId: task.agent.id,
      principalId: task.agent.principalId,
      ...(observedAt === undefined ? {} : { observedAt }),
    });
  }

  #observeTaskSession(
    task: DesktopTaskSummary,
    sessionId: string | null | undefined,
    observedAt?: string,
    allowNewBinding = false,
  ): void {
    if (
      sessionId === null ||
      sessionId === undefined ||
      task.agent.id === null ||
      task.agent.principalId === null ||
      TERMINAL_TASK_STATUSES.has(task.status)
    ) {
      return;
    }
    const input = {
      taskId: task.id,
      sessionId: taskSessionId(
        sessionId,
        task.id,
        task.agent.id,
        task.agent.principalId,
      ),
      agentId: task.agent.id,
      principalId: task.agent.principalId,
      ...(observedAt === undefined ? {} : { observedAt }),
    };
    if (allowNewBinding) {
      const touched = this.#sessionLeases.touchTaskWithoutReopen(input);
      if (
        !touched &&
        !this.#sessionLeases.hasLiveCurrentSession(task.id, input.principalId, input.sessionId, observedAt)
      )
        throw new RuntimeError("POLICY_DENIED", "Task message requires a live current-owner session.", 403);
    } else {
      this.#sessionLeases.renewTask(input);
    }
  }

  close(): void {
    if (this.#closed) {
      return;
    }
    this.#executions.close(isoNow());
    this.#events.close();
    try {
      this.#database.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } catch {
      // Closing the handle remains authoritative even when checkpointing is unavailable.
    }
    this.#database.close();
    this.#closed = true;
  }

  #ensureProject(projectRoot: string, projectName?: string): ProjectRow {
    const normalized = normalizeRoot(projectRoot);
    const existing = this.#statements
      .prepare(
        `
      SELECT id, root, normalized_root, name, created_at, updated_at
      FROM task_projects
      WHERE normalized_root = ?
    `,
      )
      .get(normalized.normalized) as ProjectRow | undefined;
    if (existing !== undefined) {
      const requestedName = boundedText(projectName, "Project name", 160);
      if (requestedName.length > 0 && requestedName !== existing.name) {
        const explicitTaskCount = this.#statements
          .prepare(
            `
          SELECT COUNT(*) AS count FROM tasks
          WHERE project_id = ? AND source != 'inferred'
        `,
          )
          .get(existing.id) as { readonly count: number };
        const defaultName = basename(existing.root) || "Workspace";
        if (explicitTaskCount.count === 0 || existing.name === defaultName) {
          const updatedAt = isoNow();
          this.#statements
            .prepare(
              `
            UPDATE task_projects SET name = ?, root = ?, updated_at = ? WHERE id = ?
          `,
            )
            .run(requestedName, normalized.root, updatedAt, existing.id);
          return {
            ...existing,
            name: requestedName,
            root: normalized.root,
            updated_at: updatedAt,
          };
        }
      }
      return existing;
    }
    const projectCount = this.#statements
      .prepare("SELECT COUNT(*) AS count FROM task_projects")
      .get() as { readonly count: number };
    if (projectCount.count >= MAX_PROJECTS) {
      throw new RuntimeError(
        "POLICY_DENIED",
        `The task registry may contain at most ${MAX_PROJECTS} projects.`,
        409,
      );
    }
    const now = isoNow();
    const row: ProjectRow = {
      id: randomUUID(),
      root: normalized.root,
      normalized_root: normalized.normalized,
      name:
        boundedText(projectName, "Project name", 160) ||
        basename(normalized.root) ||
        "Workspace",
      created_at: now,
      updated_at: now,
    };
    this.#statements
      .prepare(
        `
      INSERT INTO task_projects(id, root, normalized_root, name, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `,
      )
      .run(
        row.id,
        row.root,
        row.normalized_root,
        row.name,
        row.created_at,
        row.updated_at,
      );
    return row;
  }

  createTask(
    input: DesktopTaskCreateInput,
    principalId: string,
    defaultProjectRoot: string,
    source: DesktopTaskSource = "agent",
    sessionId?: string | null,
  ): DesktopTaskSummary {
    const normalizedPrincipalId = requiredText(principalId, "Principal id", 160);
    const { projectRoot, executionRoot } = taskProjectLocation(input.projectRoot, defaultProjectRoot);
    const requestedProjectName = boundedText(
      input.projectName,
      "Project name",
      160,
    );
    const title = requiredText(input.title, "Task title", 200);
    const category = validCategory(input.category);
    const status = validStatus(input.status, "planning");
    const summary = boundedText(input.summary, "Task summary", 2_000);
    const currentStep = boundedText(input.currentStep, "Current step", 400);
    const progress = normalizedProgress(
      input.progressCurrent,
      input.progressTotal,
    );
    const progressLabel =
      boundedText(input.progressLabel ?? undefined, "Progress label", 240) ||
      null;
    const stepsJson = JSON.stringify(normalizeSteps(input.steps));
    const agentId =
      boundedText(input.agentId, "Agent id", 128) || normalizedPrincipalId;
    const agentName =
      boundedText(input.agentName, "Agent name", 160) || "ChatGPT Agent";
    const requestedIdempotencyKey =
      boundedText(input.idempotencyKey, "Idempotency key", 256) || null;
    const idempotencyKey =
      requestedIdempotencyKey === null
        ? null
        : createHash("sha256")
            .update(normalizedPrincipalId, "utf8")
            .update("\0", "utf8")
            .update(requestedIdempotencyKey, "utf8")
            .digest("hex");
    const projectIdentity = normalizeRoot(projectRoot);
    const taskId = randomUUID();

    const result = this.#transaction(() => {
      const existingProject = this.#statements
        .prepare(
          `
        SELECT id, root, normalized_root, name, created_at, updated_at
        FROM task_projects
        WHERE normalized_root = ?
      `,
        )
        .get(projectIdentity.normalized) as ProjectRow | undefined;
      if (existingProject !== undefined && idempotencyKey !== null) {
        const existing = this.#taskRowByIdempotency(
          existingProject.id,
          idempotencyKey,
        );
        if (existing !== undefined) {
          const task = taskFromRow(existing);
          requireCurrentTaskAgent(
            task,
            normalizedPrincipalId,
            agentId,
            input.agentName,
            "Task creation replay",
          );
          const now = isoNow();
          if (
            source !== "inferred" ||
            (sessionId !== null && sessionId !== undefined)
          ) {
            this.#touchTaskSession(task, sessionId, now);
          }
          this.#relatedConversations.record(task.id, input.relatedConversation, now);
          return { created: false as const, taskId: task.id };
        }
      }

      const totalTaskCount = this.#statements
        .prepare("SELECT COUNT(*) AS count FROM tasks WHERE archived_at IS NULL")
        .get() as { readonly count: number };
      if (totalTaskCount.count >= MAX_TOTAL_TASKS) {
        throw new RuntimeError(
          "POLICY_DENIED",
          `The task registry may contain at most ${MAX_TOTAL_TASKS} tasks in total.`,
          409,
        );
      }
      if (existingProject !== undefined) {
        const taskCount = this.#statements
          .prepare("SELECT COUNT(*) AS count FROM tasks WHERE project_id = ? AND archived_at IS NULL")
          .get(existingProject.id) as { readonly count: number };
        if (taskCount.count >= MAX_TASKS_PER_PROJECT) {
          throw new RuntimeError(
            "POLICY_DENIED",
            `A project may contain at most ${MAX_TASKS_PER_PROJECT} tasks.`,
            409,
          );
        }
      }

      const project = this.#ensureProject(
        projectRoot,
        requestedProjectName.length === 0 ? undefined : requestedProjectName,
      );
      const now = isoNow();
      this.#statements
        .prepare(
          `
        INSERT INTO tasks(
          id, project_id, execution_root, idempotency_key, title, category, status, source, summary,
          current_step, progress_current, progress_total, progress_label, steps_json,
          agent_id, agent_name, principal_id, last_heartbeat_at,
          last_activity_label, last_activity_at, agent_ack_sequence,
          created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?, ?, ?)
      `,
        )
        .run(
          taskId,
          project.id,
          executionRoot,
          idempotencyKey,
          title,
          category,
          status,
          source,
          summary,
          currentStep,
          progress.current,
          progress.total,
          progressLabel,
          stepsJson,
          agentId,
          agentName,
          normalizedPrincipalId,
          now,
          now,
          now,
          TERMINAL_TASK_STATUSES.has(status) ? now : null,
        );
      this.#relatedConversations.record(taskId, input.relatedConversation, now);
      this.#touchProject(project.id, now);
      this.#appendMessage(
        taskId,
        "system",
        `Task created with status ${status}.`,
        null,
        null,
        now,
      );
      recordTaskBusinessActivity(this.#statements, taskId, now, "Task created");
      if (
        source !== "inferred" ||
        (sessionId !== null && sessionId !== undefined)
      ) {
        this.#touchTaskSession(this.requiredTask(taskId), sessionId, now);
      }
      return { created: true as const, taskId };
    });
    this.#changed();
    return this.requiredTask(result.taskId);
  }

  updateTask(
    input: DesktopTaskUpdateInput,
    principalId: string,
    sessionId?: string | null,
  ): DesktopTaskSummary {
    const normalizedPrincipalId = requiredText(
      principalId,
      "Principal id",
      160,
    );
    const current = this.requiredTask(input.taskId);
    this.#assertPrincipalCanMutate(current, normalizedPrincipalId);
    requireCurrentTaskAgent(
      current,
      normalizedPrincipalId,
      requiredText(input.agentId, "Agent id", 128),
      input.agentName,
      "Task update",
    );
    const progress = normalizedProgress(
      input.progressCurrent === undefined
        ? current.progress.current
        : input.progressCurrent,
      input.progressTotal === undefined
        ? current.progress.total
        : input.progressTotal,
    );
    const status = validStatus(input.status, current.status);
    const now = isoNow();
    const title =
      input.title === undefined
        ? current.title
        : requiredText(input.title, "Task title", 200);
    const category =
      input.category === undefined
        ? current.category
        : validCategory(input.category);
    const summary =
      input.summary === undefined
        ? current.summary
        : boundedText(input.summary, "Task summary", 2_000);
    const currentStep = input.currentStep === undefined ? current.currentStep : boundedText(input.currentStep, "Current step", 400);
    const progressLabel =
      input.progressLabel === undefined
        ? current.progress.label
        : boundedText(
            input.progressLabel ?? undefined,
            "Progress label",
            240,
          ) || null;
    const stepsJson =
      input.steps === undefined
        ? JSON.stringify(current.steps)
        : JSON.stringify(normalizeSteps(input.steps));
    const completedAt = TERMINAL_TASK_STATUSES.has(status) ? (current.completedAt ?? now) : null;
    const activity = taskBusinessActivityLabel(current, {
      title, category, status, summary, currentStep, progress: { ...progress, label: progressLabel }, stepsJson, completedAt,
    });

    this.#transaction(() => {
      if (status === "succeeded") assertTaskTerminalExecutionSucceeded(this.#database, current.id);
      this.#touchTaskSession(current, sessionId, now);
      const update = this.#statements
        .prepare(
          `
        UPDATE tasks SET
          title = ?, category = ?, status = ?, summary = ?, current_step = ?,
          progress_current = ?, progress_total = ?, progress_label = ?, steps_json = ?,
          updated_at = CASE WHEN ? THEN ? ELSE updated_at END, completed_at = ?
        WHERE id = ? AND principal_id = ? AND agent_id = ? AND archived_at IS NULL
      `,
        )
        .run(
          title,
          category,
          status,
          summary,
          currentStep,
          progress.current,
          progress.total,
          progressLabel,
          stepsJson,
          activity === null ? 0 : 1,
          now,
          completedAt,
          input.taskId,
          normalizedPrincipalId,
          input.agentId,
        );
      if (update.changes !== 1) {
        throw new RuntimeError(
          "POLICY_DENIED",
          "Task owner changed before the update could be committed.",
          409,
        );
      }
      this.#executions.status(current.id, status, now);
      if (status !== current.status) {
        this.#appendMessage(
          input.taskId,
          "system",
          `Status changed from ${current.status} to ${status}.`,
          null,
          null,
          now,
        );
      }
      if (activity !== null) {
        recordTaskBusinessActivity(this.#statements, current.id, now, activity);
        this.#touchProject(current.projectId, now);
      }
    });
    this.#changed();
    return this.requiredTask(input.taskId);
  }

  unassignTask(
    input: DesktopTaskUnassignInput,
    principalId: string,
    sessionId?: string | null,
  ): DesktopTaskSummary {
    const normalizedPrincipalId = requiredText(
      principalId,
      "Principal id",
      160,
    );
    const current = this.requiredTask(input.taskId);
    this.#assertPrincipalCanMutate(current, normalizedPrincipalId);
    this.#participants.assertOwnerTransport(current.id, { principalId: normalizedPrincipalId, sessionId });
    requireCurrentTaskAgent(
      current,
      normalizedPrincipalId,
      requiredText(input.agentId, "Agent id", 128),
      input.agentName,
      "Task unassignment",
    );
    if (
      current.source === "inferred" ||
      TERMINAL_TASK_STATUSES.has(current.status)
    ) {
      throw new RuntimeError(
        "POLICY_DENIED",
        "Only non-terminal formal Tasks can be explicitly unassigned.",
        403,
      );
    }
    const now = isoNow();
    this.#transaction(() => {
      this.#participants.ownerChanged(current.id, now);
      if (current.agent.id !== null && current.agent.principalId !== null) {
        this.#sessionLeases.closeTaskAgent(
          current.id,
          current.agent.id,
          current.agent.principalId,
          "Task owner explicitly unassigned.",
          now,
        );
        this.#executions.ownerChanged(current.id, now);
      }
      const update = this.#statements
        .prepare(
          `
        UPDATE tasks
        SET agent_id = NULL, agent_name = NULL, last_heartbeat_at = NULL, updated_at = ?
        WHERE id = ? AND principal_id = ? AND agent_id = ? AND archived_at IS NULL
      `,
        )
        .run(now, input.taskId, normalizedPrincipalId, input.agentId);
      if (update.changes !== 1) {
        throw new RuntimeError(
          "POLICY_DENIED",
          "Task owner changed before the unassignment could be committed.",
          409,
        );
      }
      this.#touchProject(current.projectId, now);
      this.#appendMessage(
        input.taskId,
        "system",
        `Task Agent ${current.agent.id} was explicitly unassigned.`,
        null,
        null,
        now,
      );
      recordTaskBusinessActivity(this.#statements, input.taskId, now, "Task Agent unassigned");
    });
    this.#changed();
    return this.requiredTask(input.taskId);
  }

  claimTask(
    input: DesktopTaskClaimInput,
    principalId: string,
    sessionId?: string | null,
  ): DesktopTaskSummary {
    const normalizedPrincipalId = requiredText(
      principalId,
      "Principal id",
      160,
    );
    const nextAgentId = requiredText(input.agentId, "Agent id", 128);
    const nextAgentName = requiredText(input.agentName, "Agent name", 160);
    const result = this.#transaction(() => {
      // Read ownership and liveness after acquiring the write lock. A failed
      // lease binding must roll back ownership, lease revocation and audit rows.
      const current = this.requiredTask(input.taskId);
      this.#assertPrincipalCanMutate(current, normalizedPrincipalId);
      if (
        current.source === "inferred" ||
        TERMINAL_TASK_STATUSES.has(current.status)
      ) {
        throw new RuntimeError(
          "POLICY_DENIED",
          "Only non-terminal formal Tasks can be explicitly claimed.",
          403,
        );
      }
      if (
        input.expectedCurrentAgentId !== undefined &&
        input.expectedCurrentAgentId !== current.agent.id
      ) {
        throw new RuntimeError(
          "POLICY_DENIED",
          "Task owner changed before the explicit claim could be applied.",
          409,
        );
      }
      if (
        current.agent.id !== null &&
        current.agent.id !== nextAgentId &&
        current.agent.presence === "online"
      ) {
        throw new RuntimeError(
          "POLICY_DENIED",
          "An online Task Agent cannot be replaced by another session.",
          409,
        );
      }
      const now = isoNow();
      this.#relatedConversations.record(current.id, input.relatedConversation, now);
      if (
        current.agent.id === nextAgentId &&
        current.agent.name === nextAgentName
      ) {
        this.#touchTaskSession(current, sessionId, now);
        return this.requiredTask(current.id);
      }
      if (
        current.agent.id !== null &&
        current.agent.principalId !== null &&
        current.agent.id !== nextAgentId
      ) {
        this.#sessionLeases.closeTaskAgent(
          current.id,
          current.agent.id,
          current.agent.principalId,
          "Task ownership explicitly changed.",
          now,
        );
        this.#executions.ownerChanged(current.id, now);
      }
      this.#participants.ownerChanged(current.id, now);
      const update = this.#statements
        .prepare(
          `
        UPDATE tasks
        SET agent_id = ?, agent_name = ?, principal_id = ?, last_heartbeat_at = ?, updated_at = ?
        WHERE id = ? AND principal_id = ?
          AND ((agent_id IS NULL AND ? IS NULL) OR agent_id = ?)
      `,
        )
        .run(
          nextAgentId,
          nextAgentName,
          normalizedPrincipalId,
          now,
          now,
          input.taskId,
          normalizedPrincipalId,
          current.agent.id,
          current.agent.id,
        );
      if (update.changes !== 1) {
        throw new RuntimeError(
          "POLICY_DENIED",
          "Task owner changed before the explicit claim could be committed.",
          409,
        );
      }
      this.#touchTaskSession(this.requiredTask(input.taskId), sessionId, now);
      this.#touchProject(current.projectId, now);
      this.#appendMessage(
        input.taskId,
        "system",
        `Task ownership explicitly changed from ${current.agent.id ?? "unassigned"} to ${nextAgentId}.`,
        null,
        null,
        now,
      );
      recordTaskBusinessActivity(this.#statements, input.taskId, now, "Task ownership changed");
      return this.requiredTask(input.taskId);
    });
    this.#changed();
    return result;
  }

  heartbeat(
    input: DesktopTaskHeartbeatInput,
    principalId: string,
    sessionId?: string | null,
  ): DesktopTaskHeartbeatResult {
    const normalizedPrincipalId = requiredText(
      principalId,
      "Principal id",
      160,
    );
    const current = this.requiredTask(input.taskId);
    this.#assertPrincipalCanMutate(current, normalizedPrincipalId);
    const agentId = requiredText(input.agentId, "Agent id", 128);
    const agentName = requireCurrentTaskAgent(
      current,
      normalizedPrincipalId,
      agentId,
      input.agentName,
      "Task heartbeat",
    );
    const progress = normalizedProgress(
      input.progressCurrent === undefined
        ? current.progress.current
        : input.progressCurrent,
      input.progressTotal === undefined
        ? current.progress.total
        : input.progressTotal,
    );
    const status = input.status === undefined ? current.status : validStatus(input.status, current.status);
    const now = isoNow();
    const acknowledgeThrough =
      input.acknowledgeThroughSequence === undefined
        ? null
        : messageSequenceValue(
            input.acknowledgeThroughSequence,
            "Acknowledged message sequence",
          );
    const currentStep =
      input.currentStep === undefined
        ? current.currentStep
        : boundedText(input.currentStep, "Current step", 400);
    const progressLabel =
      input.progressLabel === undefined
        ? current.progress.label
        : boundedText(
            input.progressLabel ?? undefined,
            "Progress label",
            240,
          ) || null;
    const completedAt = TERMINAL_TASK_STATUSES.has(status) ? (current.completedAt ?? now) : null;
    const activity = taskBusinessActivityLabel(current, { status, currentStep, progress: { ...progress, label: progressLabel }, completedAt });
    const businessChanged = activity !== null;
    const nextAck = this.#transaction(() => {
      this.#touchTaskSession(current, sessionId, now);
      const currentAck = this.#statements
        .prepare(
          `
        SELECT t.agent_ack_sequence,
          COALESCE((SELECT MAX(sequence) FROM task_messages WHERE task_id = t.id), 0)
            AS maximum_message_sequence
        FROM tasks t
        WHERE t.id = ?
      `,
        )
        .get(input.taskId) as {
        readonly agent_ack_sequence: number;
        readonly maximum_message_sequence: number;
      };
      const acknowledgedSequence =
        acknowledgeThrough === null
          ? currentAck.agent_ack_sequence
          : Math.min(
              currentAck.maximum_message_sequence,
              Math.max(currentAck.agent_ack_sequence, acknowledgeThrough),
            );
      // Lease renewal and ACK remain observable without becoming a business recency update.
      const update = this.#statements
        .prepare(
          `
        UPDATE tasks SET
          status = ?, current_step = ?, progress_current = ?, progress_total = ?,
          progress_label = ?, agent_id = ?, agent_name = ?, principal_id = ?,
          last_heartbeat_at = ?, agent_ack_sequence = ?,
          updated_at = CASE WHEN ? THEN ? ELSE updated_at END, completed_at = ?
        WHERE id = ? AND principal_id = ? AND agent_id = ? AND archived_at IS NULL
      `,
        )
        .run(
          status,
          currentStep,
          progress.current,
          progress.total,
          progressLabel,
          agentId,
          agentName,
          normalizedPrincipalId,
          now,
          acknowledgedSequence,
          businessChanged ? 1 : 0,
          now,
          completedAt,
          input.taskId,
          normalizedPrincipalId,
          agentId,
        );
      if (update.changes !== 1) {
        throw new RuntimeError(
          "POLICY_DENIED",
          "Task owner changed before the heartbeat could be committed.",
          409,
        );
      }
      this.#executions.status(current.id, status, now);
      this.#relatedConversations.record(current.id, input.relatedConversation, now);
      if (acknowledgedSequence > currentAck.agent_ack_sequence) {
        this.#statements
          .prepare(
            `
          UPDATE task_messages
          SET acknowledged_at = COALESCE(acknowledged_at, ?)
          WHERE task_id = ? AND role = 'user' AND sequence <= ?
        `,
          )
          .run(now, input.taskId, acknowledgedSequence);
      }
      if (activity !== null) {
        recordTaskBusinessActivity(this.#statements, current.id, now, activity);
        this.#touchProject(current.projectId, now);
      }
      return acknowledgedSequence;
    });
    this.#changed();
    const task = this.requiredTask(input.taskId);
    let pendingUserMessages = this.#pendingUserMessages(
      input.taskId,
      nextAck,
      50,
    );
    let result: DesktopTaskHeartbeatResult = { task, pendingUserMessages };
    while (
      pendingUserMessages.length > 1 &&
      Buffer.byteLength(JSON.stringify(result, null, 2), "utf8") >
        MAX_TASK_DETAIL_BYTES
    ) {
      pendingUserMessages = pendingUserMessages.slice(
        0,
        Math.max(1, Math.floor(pendingUserMessages.length / 2)),
      );
      result = { task, pendingUserMessages };
    }
    if (
      Buffer.byteLength(JSON.stringify(result, null, 2), "utf8") >
      MAX_TASK_DETAIL_BYTES
    ) {
      throw new RuntimeError(
        "POLICY_DENIED",
        "One task heartbeat response exceeds the bounded control-plane size.",
        409,
      );
    }
    return result;
  }

  inboxForPrincipal(principalId: string, taskLimit?: number, messageLimit?: number): DesktopTaskInbox {
    return this.#operatorInbox.forPrincipal(principalId, taskLimit, messageLimit);
  }

  inboxForSession(principalId: string, sessionId: string, workspaceRoot: string, messageLimit?: number,
    fits?: (inbox: unknown) => boolean): DesktopTaskInbox | null {
    return this.#operatorInbox.forSession(principalId, sessionId, workspaceRoot, messageLimit, fits);
  }

  /** Trusted local operator metadata; does not act as the Task's Agent or renew its session. */
  registerRelatedConversation(taskId: string, input: DesktopTaskRelatedConversationInput) {
    const links = this.#transaction(() => {
      this.requiredTask(taskId);
      this.#relatedConversations.record(taskId, input, isoNow());
      return this.#relatedConversations.list(taskId);
    });
    this.#changed();
    return links;
  }

  addUserMessage(taskId: string, content: string): DesktopTaskDetail { return this.#userMessages.add(taskId, content); }
  addUserMessageWithAttachments(input: DesktopTaskUserMessageWithAttachmentsInput): Promise<DesktopTaskDetail> {
    return this.#userMessages.withAttachments(input);
  }

  async addAgentReply(taskId: string, content: string, agentId: string, agentName: string | undefined, principalId: string, sessionId: string | null | undefined, workspaceRoot: string, input: import("./task-reply.js").TaskReplyInput): Promise<DesktopTaskDetail> {
    const blocks = taskReplyBlocksSchema.safeParse(input);
    if (blocks.success)
      return this.addAgentMessage(taskId, content, "assistant", agentId, agentName, principalId, sessionId, blocks.data);
    const task = this.requiredTask(taskId);
    this.#participants.author(task, agentId, agentName, { principalId, sessionId });
    const reply = await prepareReplyImages(this.#attachments, taskId, workspaceRoot, input);
    try { return this.addAgentMessage(taskId, content, "assistant", agentId, agentName, principalId, sessionId, reply.blocks, reply.prepared); }
    catch (error) { this.#attachments.discardPrepared(reply.prepared); throw error; }
  }

  addAgentMessage(
    taskId: string,
    content: string,
    role: Extract<DesktopTaskMessageRole, "assistant" | "system">,
    agentId: string,
    agentName: string | undefined,
    principalId: string,
    sessionId?: string | null,
    blocks?: readonly import("@sovereign/control-plane-contract").TaskReplyBlock[],
    preparedImages: readonly string[] = [],
  ): DesktopTaskDetail {
    const normalizedPrincipalId = requiredText(principalId, "Principal id", 160);
    const normalizedAgentId = requiredText(agentId, "Agent id", 128);
    const initialAuthor = this.#participants.author(this.requiredTask(taskId), normalizedAgentId, agentName, { principalId: normalizedPrincipalId, sessionId });
    if (initialAuthor.participantId !== null && (role !== "assistant" || content.startsWith("SOVEREIGN_TASK_CONTEXT_SUMMARY")))
      throw new RuntimeError("POLICY_DENIED", "Contributors may send assistant replies; system records and stage-summary ownership remain with the Task owner.", 403);
    if (initialAuthor.participantId === null && this.contextSummaries.submitMessage(taskId, content, normalizedAgentId, normalizedPrincipalId, sessionId ?? null, blocks !== undefined)) return this.detail(taskId, TASK_MUTATION_MESSAGE_WINDOW);
    const message = requiredText(content, "Message", 8_000);
    const replyBlocks = blocks === undefined ? undefined : taskReplyBlocksSchema.parse(blocks);
    this.#transaction(() => {
      const task = this.requiredTask(taskId);
      const author = this.#participants.author(task, normalizedAgentId, agentName, { principalId: normalizedPrincipalId, sessionId });
      const normalizedAgentName = author.agentName, now = isoNow();
      if (author.participantId === null) this.#observeTaskSession(task, sessionId, now, true);
      else this.#sessionLeases.renewTask({ taskId, principalId: normalizedPrincipalId, sessionId: sessionId!, agentId: normalizedAgentId, observedAt: now });
      const images = replyImageIds(replyBlocks ?? []);
      const references = this.#attachments.replyReferences(taskId, images, task.agent.principalId!, preparedImages);
      const saved = this.#appendMessage(taskId, role, message, normalizedAgentId, normalizedAgentName, now, references, undefined, replyBlocks);
      this.#attachments.publish(saved.id, taskId, images);
      this.#touchProject(task.projectId, now);
    });
    this.#changed();
    return this.detail(taskId, TASK_MUTATION_MESSAGE_WINDOW);
  }

  listMessages(
    input: DesktopTaskMessageListInput,
  ): readonly DesktopTaskMessage[] {
    this.requiredTask(input.taskId);
    const afterSequence =
      messageSequenceValue(input.afterSequence, "After sequence") ?? 0;
    const limit = Math.max(1, Math.min(input.limit ?? 100, MAX_MESSAGES));
    return taskMessagePage(this.#statements, input.taskId, afterSequence, limit);
  }

  /** Trusted workbench reads remain bound to the main Task and its exact current merge relation. */
  taskHistorySource(taskId: string, sourceTaskId: string): DesktopTaskSummary {
    const task = this.requiredTask(taskId), source = this.requiredTask(sourceTaskId);
    if (task.agent.principalId !== source.agent.principalId || !this.#history.includes(taskId, sourceTaskId)) {
      throw new RuntimeError("POLICY_DENIED", "This source does not belong to the Task's current authorized merged history.", 403);
    }
    return source;
  }

  readMessagePage(input: DesktopTaskMessageListInput) {
    this.requiredTask(input.taskId);
    return readTaskMessages(this.#statements, this.#history, input);
  }

  detail(taskId: string, messageLimit = 200, beforeSequence?: number | string): DesktopTaskDetail {
    return readTaskDetail(this.#statements, this.requiredTask(taskId), this.#history, this.contextSummaries,
      id => this.#relatedConversations.list(id), messageLimit, beforeSequence, this.#participants.snapshot(taskId));
  }

  taskForWorkspace(taskId: string, workspaceRoot: string): DesktopTaskSummary {
    const row = this.#requireTaskRow(taskId);
    assertProjectWithinWorkspace(row.execution_root ?? row.project_root, workspaceRoot);
    return taskFromRow(row);
  }

  detailForWorkspace(
    taskId: string,
    workspaceRoot: string,
    messageLimit = 200,
  ): DesktopTaskDetail {
    this.taskForWorkspace(taskId, workspaceRoot);
    return this.detail(taskId, messageLimit);
  }

  taskForPrincipalWorkspace(
    taskId: string,
    workspaceRoot: string,
    principalId: string,
  ): DesktopTaskSummary {
    const task = this.taskForWorkspace(taskId, workspaceRoot);
    this.#assertPrincipalCanRead(task, principalId);
    return task;
  }

  taskForPrincipal(taskId: string, principalId: string): DesktopTaskSummary {
    const task = this.requiredTask(taskId);
    this.#assertPrincipalCanRead(task, principalId);
    return task;
  }

  taskForReader(taskId: string, principalId: string, sessionId?: string | null): DesktopTaskSummary {
    const task = this.requiredTask(taskId);
    this.#participants.assertReader(task, { principalId, sessionId });
    return task;
  }

  /** Resolve only this grant root and its exact current merged sources; never expose an owner principal as a general read credential. */
  async readSharedTaskAttachment(taskId: string, attachmentId: string, principalId: string, sessionId: string | null | undefined,
    sourceTaskId: string | undefined, kind: "image" | "text", offsetBytes?: number, maxBytes?: number) {
    const access = () => {
      const root = this.taskForReader(taskId, principalId, sessionId);
      const source = sourceTaskId === undefined || sourceTaskId === taskId ? root : this.taskHistorySource(root.id, sourceTaskId);
      if (source.agent.principalId === null) throw new RuntimeError("POLICY_DENIED", "This shared file has no current principal.", 403);
      return { taskId: source.id, principalId: source.agent.principalId };
    };
    const source = access();
    const value = kind === "image" ? await this.#attachments.readImage(source.taskId, attachmentId, source.principalId)
      : await this.#attachments.readText(source.taskId, attachmentId, source.principalId, offsetBytes, maxBytes);
    const current = access();
    if (source.taskId !== current.taskId || source.principalId !== current.principalId) throw new RuntimeError("POLICY_DENIED", "Task file authorization changed during the read.", 403);
    return value;
  }

  detailForPrincipal(
    taskId: string,
    principalId: string,
    messageLimit = 200,
    beforeCursor?: string,
    sessionId?: string | null,
  ): DesktopTaskDetail {
    this.taskForReader(taskId, principalId, sessionId);
    return this.detail(taskId, messageLimit, beforeCursor);
  }

  snapshotForWorkspace(
    workspaceRoot: string, offset = 0, limit = DEFAULT_TASK_SNAPSHOT_LIMIT,
    archiveFilter?: DesktopTaskArchiveFilter, search?: DesktopTaskWorkspaceSearch,
  ): DesktopTaskWorkspaceSnapshot {
    return taskWorkspacePage(this.#statements, this.#revision, {
      cursorScope: workspaceRoot, projectMatches: project => projectWithinWorkspace(project.root, workspaceRoot),
    }, offset, limit, archiveFilter, search);
  }

  queryForPrincipal(principalId: string, input: TaskListQuery = {}): TaskListPage {
    return taskMcpQuery(this.#statements, this.#revision, principalId, input);
  }

  snapshotForPrincipal(
    principalId: string, offset = 0, limit = DEFAULT_TASK_SNAPSHOT_LIMIT,
    archiveFilter?: DesktopTaskArchiveFilter,
  ): DesktopTaskWorkspaceSnapshot {
    return taskWorkspacePage(this.#statements, this.#revision, {
      principalId: requiredText(principalId, "Principal id", 160),
    }, offset, limit, archiveFilter);
  }

  snapshot(
    offset = 0, limit = DEFAULT_TASK_SNAPSHOT_LIMIT, archiveFilter?: DesktopTaskArchiveFilter, search?: DesktopTaskWorkspaceSearch,
  ): DesktopTaskWorkspaceSnapshot {
    return taskWorkspacePage(this.#statements, this.#revision, {}, offset, limit, archiveFilter, search);
  }

  requiredTask(taskId: string): DesktopTaskSummary {
    return taskFromRow(this.#requireTaskRow(taskId));
  }

  #requireTaskRow(taskId: string): TaskRow {
    const id = requiredText(taskId, "Task id", 128);
    const row = this.#taskRow(id);
    if (row === undefined) {
      throw new RuntimeError("TASK_NOT_FOUND", `Unknown task: ${id}`, 404);
    }
    return row;
  }

  attachActivity(input: TaskActivityStartInput): DesktopTaskSummary {
    const principalId = requiredText(input.principalId, "Principal id", 160);
    const startedAt = requiredText(input.startedAt, "Activity start time", 64);
    if (!Number.isFinite(Date.parse(startedAt))) {
      throw new RuntimeError(
        "INVALID_INPUT",
        "Activity start time is invalid.",
        400,
      );
    }
    const workspaceRoot = existingDirectoryRoot(
      input.projectRoot,
      "Activity workspace root",
    ).root;
    const candidates = this.#statements
      .prepare(
        `
      SELECT t.*, p.name AS project_name, p.root AS project_root,
        ${taskRegistryProjection("t")}
      FROM tasks t
      JOIN task_projects p ON p.id = t.project_id
      WHERE t.principal_id = ?
        AND t.status NOT IN ('succeeded', 'failed', 'cancelled')
      ORDER BY
        CASE WHEN t.source = 'inferred' THEN 1 ELSE 0 END,
        COALESCE(t.last_heartbeat_at, t.updated_at) DESC
      LIMIT ?
    `,
      )
      .all(isoNow(), principalId, MAX_PROJECTS * 2) as unknown as TaskRow[];
    const containedCandidates = candidates.filter((candidate) =>
      projectWithinWorkspace(candidate.execution_root ?? candidate.project_root, workspaceRoot),
    );
    const explicitCandidates = candidates.filter(
      (candidate) =>
        candidate.source !== "inferred" &&
        input.sessionId !== null &&
        input.sessionId !== undefined &&
        this.#sessionLeases.hasLiveCurrentSession(
          candidate.id,
          principalId,
          input.sessionId,
          startedAt,
        ),
    );
    const active =
      explicitCandidates.length === 1
        ? explicitCandidates[0]
        : explicitCandidates.length === 0
          ? containedCandidates.find(
              (candidate) => candidate.source === "inferred",
            )
          : undefined;
    const now = startedAt;
    if (active !== undefined) {
      const activityTitle = requiredText(input.title, "Activity title", 200);
      this.#transaction(() => {
        this.#observeTaskSession(taskFromRow(active), input.sessionId, now);
        recordTaskToolExecutionStart(this.#database, active.id, input);
        this.#executions.startTool(taskFromRow(active), input);
        this.#statements
          .prepare(
            `
          UPDATE tasks SET last_activity_label = ?, last_activity_at = ?,
            updated_at = ? WHERE id = ?
        `,
          )
          .run(activityTitle, now, now, active.id);
        this.#touchProject(active.project_id, now);
      });
      this.#changed();
      return this.requiredTask(active.id);
    }

    const inferred = this.createTask(
      {
        projectRoot: workspaceRoot,
        ...(input.projectName === undefined
          ? {}
          : { projectName: input.projectName }),
        title: "ChatGPT activity",
        category: categoryFromTool(input.category, input.toolName),
        summary:
          "Automatically grouped activity that has not yet been claimed by an explicit Agent task.",
        status: "running",
        currentStep: input.title,
        agentId: principalId,
        idempotencyKey: `inferred:${principalId}`,
      },
      principalId,
      workspaceRoot,
      "inferred",
    );
    const activityTitle = requiredText(input.title, "Activity title", 200);
    this.#transaction(() => {
      recordTaskToolExecutionStart(this.#database, inferred.id, input);
      this.#statements
        .prepare(
          `
        UPDATE tasks SET status = 'running', current_step = ?, last_activity_label = ?,
          last_activity_at = ?, updated_at = ?, completed_at = NULL
        WHERE id = ?
      `,
        )
        .run(activityTitle, activityTitle, now, now, inferred.id);
      this.#touchProject(inferred.projectId, now);
    });
    this.#changed();
    return this.requiredTask(inferred.id);
  }

  completeActivity(
    taskId: string,
    outcome: "succeeded" | "failed",
    completedAt: string,
    remainingActiveCount: number,
    activityLabel: string,
    sessionId?: string | null,
    evidence?: TaskToolExecutionCompletionEvidence,
  ): DesktopTaskSummary {
    const current = this.requiredTask(taskId);
    if (!Number.isInteger(remainingActiveCount) || remainingActiveCount < 0) {
      throw new RuntimeError(
        "INVALID_INPUT",
        "Remaining active activity count must be a non-negative integer.",
        400,
      );
    }
    if (!Number.isFinite(Date.parse(completedAt))) {
      throw new RuntimeError(
        "INVALID_INPUT",
        "Activity completion time is invalid.",
        400,
      );
    }
    const normalizedActivityLabel = boundedText(
      activityLabel,
      "Activity label",
      200,
    );
    this.#transaction(() => {
      const verifiedOutcome = recordTaskToolExecutionCompletion(this.#database, taskId, sessionId ?? null, completedAt, evidence);
      this.#executions.completeTool(current, sessionId, completedAt, evidence);
      const nextStatus = current.source === "inferred" && remainingActiveCount === 0 ? (verifiedOutcome ?? outcome) : current.status;
      this.#observeTaskSession(current, sessionId, completedAt);
      this.#statements
        .prepare(
          `
        UPDATE tasks SET last_activity_label = ?, last_activity_at = ?,
          status = ?, updated_at = ?, completed_at = ?
        WHERE id = ?
      `,
        )
        .run(
          normalizedActivityLabel,
          completedAt,
          nextStatus,
          completedAt,
          TERMINAL_TASK_STATUSES.has(nextStatus)
            ? completedAt
            : current.completedAt,
          taskId,
        );
      this.#executions.status(taskId, nextStatus, completedAt);
      this.#touchProject(current.projectId, completedAt);
    });
    this.#changed();
    return this.requiredTask(taskId);
  }

  #pendingUserMessages(
    taskId: string,
    afterSequence: number,
    limit: number,
  ): readonly DesktopTaskMessage[] {
    return taskMessagePage(this.#statements, taskId, afterSequence, limit, true);
  }

  projectIdentity(projectId: string): Pick<ProjectRow, "id" | "name" | "root"> {
    const project = this.#statements.prepare("SELECT id, name, root FROM task_projects WHERE id = ?")
      .get(requiredText(projectId, "Project id", 128)) as Pick<ProjectRow, "id" | "name" | "root"> | undefined;
    if (project === undefined) throw new RuntimeError("TASK_NOT_FOUND", "Task project was not found.", 404);
    return project;
  }

  #assertPrincipalCanRead(task: DesktopTaskSummary, principalId: string): void {
    const normalizedPrincipal = requiredText(principalId, "Principal id", 160);
    if (task.agent.principalId !== normalizedPrincipal) {
      throw new RuntimeError("TASK_NOT_FOUND", `Unknown task: ${task.id}`, 404);
    }
  }

  #assertPrincipalCanMutate(
    task: DesktopTaskSummary,
    principalId: string,
  ): void {
    const normalizedPrincipal = requiredText(principalId, "Principal id", 160);
    if (task.agent.principalId !== normalizedPrincipal) {
      throw new RuntimeError(
        "POLICY_DENIED",
        "This task belongs to another Agent principal.",
        403,
      );
    }
  }

  #taskRow(taskId: string): TaskRow | undefined {
    return this.#statements
      .prepare(
        `
      SELECT t.*, p.name AS project_name, p.root AS project_root,
        ${taskRegistryProjection("t")}
      FROM tasks t
      JOIN task_projects p ON p.id = t.project_id
      WHERE t.id = ?
    `,
      )
      .get(isoNow(), taskId) as TaskRow | undefined;
  }

  #taskRowByIdempotency(
    projectId: string,
    idempotencyKey: string,
  ): TaskRow | undefined {
    return this.#statements
      .prepare(
        `
      SELECT t.*, p.name AS project_name, p.root AS project_root,
        ${taskRegistryProjection("t")}
      FROM tasks t
      JOIN task_projects p ON p.id = t.project_id
      WHERE t.project_id = ? AND t.idempotency_key = ?
    `,
      )
      .get(isoNow(), projectId, idempotencyKey) as TaskRow | undefined;
  }

  #appendMessage(
    taskId: string, role: DesktopTaskMessageRole, content: string, agentId: string | null,
    agentName: string | null, createdAt: string,
    attachments: readonly DesktopTaskAttachmentReference[] = [], requestId?: string,
    blocks?: readonly import("@sovereign/control-plane-contract").TaskReplyBlock[],
  ): DesktopTaskMessage {
    const message = appendTaskMessage(this.#statements, {
      taskId, role, content, agentId, agentName, createdAt, attachments,
      ...(requestId === undefined ? {} : { requestId }),
      ...(blocks === undefined ? {} : { blocks }),
    });
    recordTaskBusinessActivity(this.#statements, taskId, createdAt, taskMessageActivityLabel(role));
    return message;
  }

  #transaction<T>(operation: () => T): T {
    this.#database.exec("BEGIN IMMEDIATE;");
    try {
      const result = operation();
      this.#database.exec("COMMIT;");
      return result;
    } catch (error) {
      try {
        this.#database.exec("ROLLBACK;");
      } catch {
        // Preserve the original operation failure.
      }
      throw error;
    }
  }

  #touchProject(projectId: string, updatedAt: string): void {
    this.#statements
      .prepare("UPDATE task_projects SET updated_at = ? WHERE id = ?")
      .run(updatedAt, projectId);
  }

  #changed(): void {
    this.#revision += 1;
    this.#events.changed();
    this.#continuations.taskStateChanged();
    try {
      this.#onChanged?.();
    } catch {
      // UI notification is best effort and never changes persisted task state.
    }
  }
}
