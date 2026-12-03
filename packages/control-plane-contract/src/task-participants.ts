/** A contributor grant never transfers the Task owner or grants filesystem access. */
export type TaskParticipantState = "requested" | "active" | "revoked" | "closed" | "expired";
export type TaskParticipantWorkStatus = "assigned" | "working" | "blocked" | "done";
export interface TaskParticipant {
  readonly id: string;
  readonly taskId: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly role: "contributor";
  readonly state: TaskParticipantState;
  readonly assignment: string;
  readonly workStatus: TaskParticipantWorkStatus;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly approvedAt: string | null;
  readonly endedAt: string | null;
  readonly lastSeenAt: string | null;
  /** Personal receipt for this Task's sequence space; never acknowledges merged sources or the owner inbox. */
  readonly acknowledgedSequence: number;
  readonly unreadUserMessageCount: number;
}
export interface TaskParticipantRequest extends TaskParticipant {
  readonly identity: { readonly principalId: string; readonly sessionId: string };
}
export interface TaskParticipantDirectory {
  readonly schemaVersion: "scr.task-participants/v1";
  readonly taskId: string;
  readonly ownerEpoch: number;
  readonly offset: number;
  readonly total: number;
  readonly nextOffset: number | null;
  readonly participants: readonly (TaskParticipant | TaskParticipantRequest)[];
}
export interface TaskParticipantRequestInput {
  readonly taskId: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly assignment?: string;
}
export interface TaskParticipantManageInput {
  readonly taskId: string;
  readonly agentId: string;
  readonly expectedOwnerEpoch: number;
  readonly participantId: string;
  readonly expectedRevision: number;
  readonly action: "approve" | "assign" | "revoke";
  readonly assignment?: string;
}
export interface TaskParticipantCheckInInput {
  readonly taskId: string;
  readonly agentId: string;
  readonly workStatus?: TaskParticipantWorkStatus;
  readonly acknowledgeThroughSequence?: number;
}

/** Creation intent is not an invitation or a grant. The child must request on its own authenticated session. */
export interface TaskParticipantBindingInput {
  readonly taskId: string;
  readonly ownerAgentId: string;
  readonly expectedOwnerEpoch: number;
  readonly childAgentId: string;
  readonly childAgentName: string;
  readonly assignment?: string;
}
export interface TaskParticipantBindingIntent {
  readonly taskId: string;
  readonly ownerAgentId: string;
  readonly ownerEpoch: number;
  readonly childAgentId: string;
  readonly childAgentName: string;
  readonly assignment: string;
}
export interface TaskParticipantBindingContext {
  readonly principalId: string;
  readonly sessionId: string | null | undefined;
}
export interface TaskParticipantBindingStatus {
  readonly state: "waiting-for-request" | "awaiting-approval" | "participant-approved" | "inactive" | "invalidated";
  /** A candidate selected by the expected name/ID does not attest its originating native conversation. */
  readonly nativeSessionBinding: "unverified";
  readonly candidateRequests: readonly (TaskParticipant | TaskParticipantRequest)[];
}
export interface TaskParticipantBindingHost {
  prepare(input: TaskParticipantBindingInput, context: TaskParticipantBindingContext): TaskParticipantBindingIntent;
  inspect(intent: TaskParticipantBindingIntent, context: TaskParticipantBindingContext): TaskParticipantBindingStatus;
}
