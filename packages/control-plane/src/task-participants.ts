import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { DesktopTaskSummary, TaskParticipant, TaskParticipantCheckInInput, TaskParticipantDirectory,
  TaskParticipantManageInput, TaskParticipantRequest, TaskParticipantRequestInput, TaskParticipantWorkStatus,
  TaskParticipantBindingInput, TaskParticipantBindingIntent, TaskParticipantBindingStatus } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";
import { requireCurrentTaskAgent } from "./task-agent-ownership.js";
import { requiredText } from "./task-registry-model.js";
import { TASK_SESSION_LEASE_TABLE, type TaskSessionLeaseStore, type TaskSessionLeaseTouchInput } from "./task-session-leases.js";
import { initializeTaskParticipants, MAX_CURRENT_PARTICIPANTS, TASK_OWNER_EPOCH_TABLE, TASK_PARTICIPANT_TABLE } from "./task-participant-schema.js";

export interface TaskParticipantContext { readonly principalId: string; readonly sessionId: string | null | undefined }
interface ParticipantRow {
  readonly id: string; readonly task_id: string; readonly principal_id: string; readonly session_id: string;
  readonly agent_id: string; readonly agent_name: string; readonly owner_principal_id: string; readonly owner_agent_id: string;
  readonly owner_epoch: number; readonly state: "requested" | "active" | "revoked" | "closed"; readonly assignment: string;
  readonly work_status: TaskParticipantWorkStatus; readonly revision: number; readonly ack_sequence: number;
  readonly created_at: string; readonly updated_at: string; readonly approved_at: string | null; readonly ended_at: string | null;
}
interface ParticipantOptions {
  readonly task: (id: string) => DesktopTaskSummary;
  readonly transaction: <T>(action: () => T) => T;
  readonly changed: () => void;
  readonly audit: (taskId: string, content: string, now: string) => void;
}
const denied = (message = "This session has no active contributor grant for this Task."): never => { throw new RuntimeError("POLICY_DENIED", message, 403); };
const conflict = (message: string): never => { throw new RuntimeError("POLICY_DENIED", message, 409); };
function identity(context: TaskParticipantContext) {
  const principalId = requiredText(context.principalId, "Principal id", 160);
  if (context.sessionId == null) return denied("Contributor access requires an authenticated transport session.");
  const sessionId = requiredText(context.sessionId, "Transport session id", 160);
  return { principalId, sessionId };
}
function assignment(value: string | undefined): string {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > 2000) throw new RuntimeError("INVALID_INPUT", "Contributor assignment must be at most 2,000 characters.", 400);
  return value.trim();
}

/** Grants are exact Task + principal + transport + owner epoch. They confer no execution workspace or owner powers. */
export class TaskParticipants {
  constructor(readonly database: DatabaseSync, readonly leases: TaskSessionLeaseStore, readonly options: ParticipantOptions) {
    initializeTaskParticipants(database);
  }

  ownerEpoch(taskId: string): number {
    return (this.database.prepare(`SELECT epoch FROM ${TASK_OWNER_EPOCH_TABLE} WHERE task_id = ?`).get(taskId) as { epoch: number } | undefined)?.epoch ?? 0;
  }

  #row(id: string): ParticipantRow {
    const row = this.database.prepare(`SELECT * FROM ${TASK_PARTICIPANT_TABLE} WHERE id = ?`).get(id) as unknown as ParticipantRow | undefined;
    if (!row) return denied("Unknown contributor request.");
    return row;
  }

  #session(taskId: string, context: TaskParticipantContext): ParticipantRow | undefined {
    if (context.sessionId == null) return undefined;
    return this.database.prepare(`SELECT * FROM ${TASK_PARTICIPANT_TABLE} WHERE task_id = ? AND principal_id = ? AND session_id = ?`)
      .get(taskId, context.principalId, context.sessionId) as unknown as ParticipantRow | undefined;
  }

  #current(row: ParticipantRow, task = this.options.task(row.task_id)): boolean {
    return task.archivedAt === null && task.source !== "inferred" && task.agent.id === row.owner_agent_id &&
      task.agent.principalId === row.owner_principal_id && this.ownerEpoch(task.id) === row.owner_epoch;
  }

  #lease(row: ParticipantRow) {
    return this.database.prepare(`SELECT last_seen_at_unix_ms AS lastSeen, expires_at_unix_ms AS expires, closed_at_unix_ms AS closed
      FROM ${TASK_SESSION_LEASE_TABLE} WHERE task_id = ? AND session_id = ? AND principal_id = ? AND agent_id = ?`)
      .get(row.task_id, row.session_id, row.principal_id, row.agent_id) as { lastSeen: number; expires: number; closed: number | null } | undefined;
  }

  /** Used only by the existing lease store; lease liveness is checked there and is never fabricated by this predicate. */
  isGrantedIdentity(input: TaskSessionLeaseTouchInput): boolean {
    const row = this.#session(input.taskId, input);
    return row !== undefined && row.agent_id === input.agentId && row.state === "active" && this.#current(row);
  }

  #active(row: ParticipantRow): boolean {
    const lease = this.#lease(row);
    return row.state === "active" && this.#current(row) && lease !== undefined && lease.closed === null && lease.expires > Date.now();
  }

  #view(row: ParticipantRow, includeIdentity = false): TaskParticipant | TaskParticipantRequest {
    const lease = this.#lease(row);
    const state = row.state === "active" && !this.#active(row) ? "expired" : row.state;
    const unread = this.database.prepare("SELECT COUNT(*) AS count FROM task_messages WHERE task_id = ? AND role = 'user' AND sequence > ?")
      .get(row.task_id, row.ack_sequence) as { count: number };
    return { id: row.id, taskId: row.task_id, agentId: row.agent_id, agentName: row.agent_name, role: "contributor", state,
      assignment: row.assignment, workStatus: row.work_status, revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at,
      approvedAt: row.approved_at, endedAt: row.ended_at, lastSeenAt: lease ? new Date(lease.lastSeen).toISOString() : null,
      acknowledgedSequence: row.ack_sequence, unreadUserMessageCount: this.#active(row) ? unread.count : 0,
      ...(includeIdentity ? { identity: { principalId: row.principal_id, sessionId: row.session_id } } : {}) };
  }

  #require(row: ParticipantRow | undefined, agentId?: string, agentName?: string): ParticipantRow {
    if (!row || !this.#active(row)) return denied();
    if (agentId !== undefined && row.agent_id !== agentId || agentName !== undefined && row.agent_name !== agentName)
      return denied("A contributor cannot impersonate or rename another Task Agent.");
    return row;
  }

  assertReader(task: DesktopTaskSummary, context: TaskParticipantContext): void {
    const row = this.#session(task.id, context);
    // A bound contributor transport cannot bypass a revoked grant by supplying the owner's identity.
    if (row) { this.#require(row); return; }
    if (task.agent.principalId === context.principalId) return;
    // Preserve the existing non-disclosure response for unrelated principals and transports.
    throw new RuntimeError("TASK_NOT_FOUND", `Unknown task: ${task.id}`, 404);
  }

  author(task: DesktopTaskSummary, agentId: string, agentName: string | undefined, context: TaskParticipantContext) {
    const row = this.#session(task.id, context);
    if (row) {
      const participant = this.#require(row, agentId, agentName);
      return { agentName: participant.agent_name, participantId: participant.id };
    }
    return { agentName: requireCurrentTaskAgent(task, context.principalId, agentId, agentName, "Task message"), participantId: null };
  }

  assertOwnerTransport(taskId: string, context: TaskParticipantContext): void {
    if (this.#session(taskId, context)) denied("A contributor transport cannot act as the Task owner.");
  }

  assertOwnerSession(task: DesktopTaskSummary, agentId: string, context: TaskParticipantContext): void {
    requireCurrentTaskAgent(task, context.principalId, agentId, undefined, "Contributor management");
    const who = identity(context);
    if (this.#session(task.id, who) || !this.leases.hasLiveCurrentSession(task.id, who.principalId, who.sessionId))
      denied("Contributor management requires the Task owner's live authenticated session.");
  }

  /** Snapshot the live owner's intent only. No participant row, session or authorization is created. */
  prepareBindingIntent(input: TaskParticipantBindingInput, context: TaskParticipantContext): TaskParticipantBindingIntent {
    const taskId = requiredText(input.taskId, "Task id", 128), ownerAgentId = requiredText(input.ownerAgentId, "Owner Agent id", 128);
    const childAgentId = requiredText(input.childAgentId, "Child Agent id", 128);
    const childAgentName = requiredText(input.childAgentName, "Child Agent name", 160), work = assignment(input.assignment);
    return this.options.transaction(() => {
      const task = this.options.task(taskId);
      this.assertOwnerSession(task, ownerAgentId, context);
      const ownerEpoch = this.ownerEpoch(taskId);
      if (task.source === "inferred" || task.archivedAt !== null ||
          !Number.isSafeInteger(input.expectedOwnerEpoch) || input.expectedOwnerEpoch !== ownerEpoch)
        conflict("Task ownership changed. Read the current owner epoch before creating a child.");
      if (task.agent.id === childAgentId || task.agent.name === childAgentName)
        denied("A child must use its own contributor identity, not the Task owner's identity.");
      return { taskId, ownerAgentId, ownerEpoch, childAgentId, childAgentName, assignment: work };
    });
  }

  /** Read the existing roster under its existing Task access rules. A name match is only a candidate. */
  inspectBindingIntent(intent: TaskParticipantBindingIntent, context: TaskParticipantContext): TaskParticipantBindingStatus {
    return this.options.transaction(() => {
      const task = this.options.task(intent.taskId);
      this.assertReader(task, context);
      if (task.source === "inferred" || task.archivedAt !== null || task.agent.id !== intent.ownerAgentId ||
          this.ownerEpoch(task.id) !== intent.ownerEpoch)
        return { state: "invalidated", nativeSessionBinding: "unverified", candidateRequests: [] };
      const includeIdentity = task.agent.principalId === context.principalId && !this.#session(task.id, context);
      const rows = this.database.prepare("SELECT * FROM " + TASK_PARTICIPANT_TABLE +
        " WHERE task_id=? AND owner_epoch=? AND owner_agent_id=? AND agent_id=? AND agent_name=?" +
        (includeIdentity ? "" : " AND state='active'") +
        " ORDER BY CASE WHEN state='active' THEN 0 WHEN state='requested' THEN 1 ELSE 2 END, updated_at DESC, id DESC LIMIT ?")
        .all(task.id, intent.ownerEpoch, intent.ownerAgentId, intent.childAgentId, intent.childAgentName, MAX_CURRENT_PARTICIPANTS) as unknown as ParticipantRow[];
      const candidates = rows.map(row => this.#view(row, includeIdentity));
      const state = candidates.some(row => row.state === "active") ? "participant-approved" :
        candidates.some(row => row.state === "requested") ? "awaiting-approval" :
        candidates.length === 0 ? "waiting-for-request" : "inactive";
      return { state, nativeSessionBinding: "unverified", candidateRequests: candidates };
    });
  }

  /** New requests disclose only the requester's own identity and submitted assignment. */
  request(input: TaskParticipantRequestInput, context: TaskParticipantContext): TaskParticipantRequest {
    const who = identity(context), agentId = requiredText(input.agentId, "Agent id", 128), agentName = requiredText(input.agentName, "Agent name", 160);
    const work = assignment(input.assignment);
    const result = this.options.transaction(() => {
      const task = this.options.task(input.taskId);
      if (task.source === "inferred" || task.archivedAt !== null || task.agent.id === null || task.agent.principalId === null)
        denied("This Task cannot accept a contributor request.");
      const previous = this.#session(task.id, who);
      if (previous) {
        if (previous.agent_id !== agentId || previous.agent_name !== agentName) denied("This transport is already bound to another contributor identity.");
        return this.#view(previous, true) as TaskParticipantRequest;
      }
      if (task.agent.id === agentId || task.agent.name === agentName || this.leases.hasLiveCurrentSession(task.id, who.principalId, who.sessionId))
        denied("The owner session and identity cannot be registered as a contributor.");
      const duplicate = this.database.prepare(`SELECT 1 FROM ${TASK_PARTICIPANT_TABLE} WHERE task_id = ? AND state = 'active'
        AND (agent_id = ? OR agent_name = ?) LIMIT 1`).get(task.id, agentId, agentName);
      if (duplicate) conflict("This Task already has an authorized contributor using that Agent identity.");
      const count = this.database.prepare(`SELECT COUNT(*) AS count FROM ${TASK_PARTICIPANT_TABLE} WHERE task_id = ? AND state IN ('requested','active')`)
        .get(task.id) as { count: number };
      if (count.count >= MAX_CURRENT_PARTICIPANTS) conflict("Close old contributor requests before adding more to this Task.");
      const id = randomUUID(), now = new Date().toISOString();
      this.database.prepare(`INSERT INTO ${TASK_PARTICIPANT_TABLE}
        (id,task_id,principal_id,session_id,agent_id,agent_name,owner_principal_id,owner_agent_id,owner_epoch,state,assignment,work_status,revision,ack_sequence,created_at,updated_at,approved_at,ended_at)
        VALUES (?,?,?,?,?,?,?,?,?,'requested',?,'assigned',1,0,?,?,NULL,NULL)`)
        .run(id, task.id, who.principalId, who.sessionId, agentId, agentName, task.agent.principalId!, task.agent.id!, this.ownerEpoch(task.id), work, now, now);
      return this.#view(this.#row(id), true) as TaskParticipantRequest;
    });
    this.options.changed();
    return result;
  }

  manage(input: TaskParticipantManageInput, context: TaskParticipantContext): TaskParticipantRequest {
    const result = this.options.transaction(() => {
      const task = this.options.task(input.taskId);
      this.assertOwnerSession(task, input.agentId, context);
      const epoch = this.ownerEpoch(task.id), row = this.#row(input.participantId);
      if (!Number.isSafeInteger(input.expectedOwnerEpoch) || input.expectedOwnerEpoch !== epoch ||
          row.task_id !== task.id || row.owner_epoch !== epoch || !this.#current(row) ||
          !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision !== row.revision)
        conflict("Task ownership or this contributor request changed. Read the current participant directory before retrying.");
      const now = new Date().toISOString();
      if (input.action === "approve") {
        if (row.state !== "requested") conflict("Only a pending contributor request can be approved.");
        const active = this.database.prepare("SELECT 1 FROM " + TASK_PARTICIPANT_TABLE +
          " WHERE task_id=? AND state='active' AND (agent_id=? OR agent_name=?) LIMIT 1").get(task.id, row.agent_id, row.agent_name);
        if (active) conflict("This Task already has an authorized contributor using that Agent identity.");
        this.database.prepare(`UPDATE ${TASK_PARTICIPANT_TABLE} SET state='active', assignment=?, revision=revision+1, approved_at=?, updated_at=? WHERE id=?`)
          .run(input.assignment === undefined ? row.assignment : assignment(input.assignment), now, now, row.id);
        this.leases.touchParticipant({ taskId: task.id, principalId: row.principal_id, sessionId: row.session_id, agentId: row.agent_id, observedAt: now });
      } else if (input.action === "assign") {
        if (!this.#active(row)) denied();
        this.database.prepare(`UPDATE ${TASK_PARTICIPANT_TABLE} SET assignment=?, work_status='assigned', revision=revision+1, updated_at=? WHERE id=?`)
          .run(assignment(input.assignment), now, row.id);
      } else if (input.action === "revoke") {
        if (row.state === "revoked" || row.state === "closed") conflict("This contributor request has already ended.");
        this.#end(row, "revoked", now);
      } else throw new RuntimeError("INVALID_INPUT", "Unknown contributor management action.", 400);
      this.options.audit(task.id, `Contributor ${row.agent_name} (${row.agent_id}) ${input.action === "approve" ? "was authorized" : input.action === "revoke" ? "was revoked" : "received an updated assignment"}.`, now);
      return this.#view(this.#row(row.id), true) as TaskParticipantRequest;
    });
    this.options.changed();
    return result;
  }

  checkIn(input: TaskParticipantCheckInInput, context: TaskParticipantContext): TaskParticipant {
    const who = identity(context);
    const result = this.options.transaction(() => {
      const row = this.#require(this.#session(input.taskId, who), input.agentId);
      if (input.workStatus !== undefined && !["assigned","working","blocked","done"].includes(input.workStatus))
        throw new RuntimeError("INVALID_INPUT", "Unknown contributor work status.", 400);
      const maximum = this.database.prepare("SELECT next_message_sequence - 1 AS maximum FROM tasks WHERE id=?").get(row.task_id) as { maximum: number };
      const through = input.acknowledgeThroughSequence ?? row.ack_sequence;
      if (!Number.isSafeInteger(through) || through < 0 || through > maximum.maximum)
        throw new RuntimeError("INVALID_INPUT", "Personal acknowledgement must refer to this Task's existing sequence space.", 400);
      const now = new Date().toISOString();
      this.leases.renewTask({ taskId: row.task_id, principalId: who.principalId, sessionId: who.sessionId, agentId: row.agent_id, observedAt: now });
      this.database.prepare(`UPDATE ${TASK_PARTICIPANT_TABLE} SET work_status=?, ack_sequence=MAX(ack_sequence,?), revision=revision+1, updated_at=? WHERE id=?`)
        .run(input.workStatus ?? row.work_status, through, now, row.id);
      return this.#view(this.#row(row.id));
    });
    this.options.changed();
    return result;
  }

  list(taskId: string, context: TaskParticipantContext, offset = 0, limit = 50): TaskParticipantDirectory {
    const task = this.options.task(taskId);
    this.assertReader(task, context);
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw new RuntimeError("INVALID_INPUT", "Contributor page must have a nonnegative offset and a limit from 1 through 100.", 400);
    const includeIdentity = task.agent.principalId === context.principalId && !this.#session(task.id, context);
    const filter = includeIdentity ? "" : " AND state = 'active'";
    const total = (this.database.prepare(`SELECT COUNT(*) AS count FROM ${TASK_PARTICIPANT_TABLE} WHERE task_id=?${filter}`).get(taskId) as { count: number }).count;
    const rows = this.database.prepare(`SELECT * FROM ${TASK_PARTICIPANT_TABLE} WHERE task_id=?${filter} ORDER BY created_at, id LIMIT ? OFFSET ?`)
      .all(taskId, limit, offset) as unknown as ParticipantRow[];
    return { schemaVersion: "scr.task-participants/v1", taskId, ownerEpoch: this.ownerEpoch(taskId), offset, total,
      nextOffset: offset + rows.length < total ? offset + rows.length : null, participants: rows.map(row => this.#view(row, includeIdentity)) };
  }

  /** Bounded current roster for native details; old author identities remain in the original messages. */
  snapshot(taskId: string): readonly TaskParticipant[] {
    const rows = this.database.prepare(`SELECT * FROM ${TASK_PARTICIPANT_TABLE} WHERE task_id=? AND state IN ('requested','active') ORDER BY created_at, id LIMIT ?`)
      .all(taskId, MAX_CURRENT_PARTICIPANTS) as unknown as ParticipantRow[];
    return rows.filter(row => this.#current(row)).map(row => this.#view(row));
  }

  #end(row: ParticipantRow, state: "revoked" | "closed", now: string): void {
    this.database.prepare(`UPDATE ${TASK_PARTICIPANT_TABLE} SET state=?, ended_at=?, updated_at=?, revision=revision+1 WHERE id=?`).run(state, now, now, row.id);
    if (row.state === "active") this.leases.closeTaskAgent(row.task_id, row.agent_id, row.principal_id, "Contributor authorization ended.", now);
  }

  /** Registry calls these inside its existing ownership/session transaction. */
  ownerChanged(taskId: string, now: string): void {
    this.database.prepare(`INSERT INTO ${TASK_OWNER_EPOCH_TABLE}(task_id,epoch) VALUES (?,1)
      ON CONFLICT(task_id) DO UPDATE SET epoch=epoch+1`).run(taskId);
    const rows = this.database.prepare(`SELECT * FROM ${TASK_PARTICIPANT_TABLE} WHERE task_id=? AND state IN ('requested','active')`)
      .all(taskId) as unknown as ParticipantRow[];
    for (const row of rows) this.#end(row, "revoked", now);
  }

  closeSession(principalId: string, sessionId: string, now: string): readonly string[] {
    const rows = this.database.prepare(`SELECT * FROM ${TASK_PARTICIPANT_TABLE} WHERE principal_id=? AND session_id=? AND state IN ('requested','active')`)
      .all(principalId, sessionId) as unknown as ParticipantRow[];
    for (const row of rows) this.#end(row, "closed", now);
    return [...new Set(rows.map(row => row.task_id))];
  }
}
