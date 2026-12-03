import { randomUUID } from "node:crypto";
import { MaintenanceJournal } from "./maintenance-journal.js";
import { MaintenanceError, maintenanceOriginalPin, maintenanceIdentifier, maintenanceRecord, maintenanceTime, type MaintenanceManifest, type MaintenanceReleasePin } from "./maintenance-manifest.js";

export const MAINTENANCE_PHASES = ["prepared", "handoff-pending", "retirement-pending", "maintenance-ready", "stopping", "switching", "starting", "verifying", "verified", "succeeded", "rolling-back", "rolled-back", "restored-original", "aborted", "failed"] as const;
export type MaintenancePhase = typeof MAINTENANCE_PHASES[number];
export type MaintenanceAction = "abort" | "rollback";
export const MAINTENANCE_FAILURE_CODES = ["VERIFY_FAILED", "START_FAILED", "HEALTH_FAILED", "WORKER_INTERRUPTED", "HANDOFF_FAILED", "ROLLBACK_FAILED"] as const;
type FailureCode = typeof MAINTENANCE_FAILURE_CODES[number];
export interface MaintenanceCommand { readonly transactionId: string; readonly expectedRevision: number; readonly requestId: string }
export interface MaintenanceProgress {
  readonly transactionId: string; readonly expectedRevision: number; readonly phase: MaintenancePhase;
  readonly verification: MaintenanceReleasePin | null; readonly failureCode: FailureCode | null;
}
type Event =
  | { readonly type: "created"; readonly at: string }
  | { readonly type: "request"; readonly at: string; readonly action: MaintenanceAction; readonly requestId: string; readonly expectedRevision: number }
  | { readonly type: "release-connection"; readonly at: string; readonly requestId: string; readonly expectedRevision: number }
  | { readonly type: "recover-connection"; readonly at: string; readonly requestId: string; readonly expectedRevision: number }
  | { readonly type: "progress"; readonly at: string; readonly phase: MaintenancePhase; readonly verification: MaintenanceReleasePin | null; readonly failureCode: FailureCode | null };
const NEXT: Readonly<Record<MaintenancePhase, readonly MaintenancePhase[]>> = {
  prepared: ["handoff-pending", "aborted", "failed"],
  "handoff-pending": ["retirement-pending", "maintenance-ready", "stopping", "aborted", "failed"],
  "retirement-pending": ["stopping", "aborted", "failed"],
  "maintenance-ready": ["stopping", "switching", "rolling-back", "aborted", "failed"],
  stopping: ["maintenance-ready", "switching", "rolling-back", "failed"], switching: ["starting", "rolling-back", "failed"],
  starting: ["verifying", "rolling-back", "failed"], verifying: ["verified", "succeeded", "rolling-back", "failed"],
  verified: ["succeeded", "rolling-back", "failed"],
  succeeded: ["rolling-back"], "rolling-back": ["rolled-back", "restored-original", "failed"], "rolled-back": [], "restored-original": [], aborted: [],
  failed: ["rolling-back", "aborted"],
};
const TERMINAL = new Set<MaintenancePhase>(["succeeded", "rolled-back", "restored-original", "aborted"]);
const RELEASE_READY = new Set<MaintenancePhase>(["verified", "succeeded", "rolled-back", "restored-original", "aborted"]);
export interface MaintenanceStatus {
  readonly schemaVersion: "scr.maintenance-status/v1";
  readonly transactionId: string; readonly revision: number; readonly phase: MaintenancePhase;
  readonly updatedAt: string; readonly expiresAt: string;
  readonly original?: MaintenanceReleasePin; readonly candidate: MaintenanceReleasePin; readonly rollback: MaintenanceReleasePin;
  readonly requestedAction: MaintenanceAction | null; readonly requestedBy: string | null;
  readonly verifiedRelease: MaintenanceReleasePin | null; readonly failureCode: FailureCode | null;
  readonly recoveryRequired: boolean;
  readonly stopBoundaryCrossed: boolean;
  /** Replayed from durable starting progress; never reset by rollback or failure. */
  readonly candidateStartAuthorized: boolean;
  readonly externalRouteOwner: "main" | "maintenance" | "released";
  readonly hostInstanceId: string;
  /** A real external Chat call must validate continuity; connector readiness alone cannot do so. */
  readonly chatContinuity: "not-yet-validated";
}
function revision(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw new MaintenanceError("INVALID_INPUT", "Expected maintenance revision is invalid.");
  return value as number;
}
function phase(value: unknown): MaintenancePhase {
  if (typeof value !== "string" || !(MAINTENANCE_PHASES as readonly string[]).includes(value)) throw new MaintenanceError("INVALID_INPUT", "Maintenance phase is invalid.");
  return value as MaintenancePhase;
}
function verification(value: unknown): MaintenanceReleasePin | null {
  if (value === null) return null;
  const pin = maintenanceRecord(value, ["releaseId", "manifestSha256"], "Verification");
  if (typeof pin.releaseId !== "string" || !/^[a-z0-9][a-z0-9._-]{0,127}$/u.test(pin.releaseId) ||
      typeof pin.manifestSha256 !== "string" || !/^[a-f0-9]{64}$/u.test(pin.manifestSha256)) throw new MaintenanceError("INVALID_INPUT", "Release verification is invalid.");
  return { releaseId: pin.releaseId, manifestSha256: pin.manifestSha256 };
}
function failure(value: unknown): FailureCode | null {
  if (value === null) return null;
  if (typeof value !== "string" || !(MAINTENANCE_FAILURE_CODES as readonly string[]).includes(value)) throw new MaintenanceError("INVALID_INPUT", "Maintenance failure code is invalid.");
  return value as FailureCode;
}
function parseEvent(value: unknown): Event {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new MaintenanceError("JOURNAL_CORRUPT", "Maintenance event is invalid.");
  const type = (value as Record<string, unknown>).type;
  if (type === "created") {
    const v = maintenanceRecord(value, ["type", "at"], "Created event");
    return { type, at: maintenanceTime(v.at) };
  }
  if (type === "request") {
    const v = maintenanceRecord(value, ["type", "at", "action", "requestId", "expectedRevision"], "Request event");
    if (v.action !== "abort" && v.action !== "rollback") throw new MaintenanceError("JOURNAL_CORRUPT", "Maintenance action is invalid.");
    return { type, at: maintenanceTime(v.at), action: v.action, requestId: maintenanceIdentifier(v.requestId, "request"), expectedRevision: revision(v.expectedRevision) };
  }
  if (type === "release-connection" || type === "recover-connection") {
    const v = maintenanceRecord(value, ["type", "at", "requestId", "expectedRevision"], "Connection release event");
    const command = { at: maintenanceTime(v.at), requestId: maintenanceIdentifier(v.requestId, "request"), expectedRevision: revision(v.expectedRevision) };
    return type === "release-connection" ? { type, ...command } : { type, ...command };
  }
  const v = maintenanceRecord(value, ["type", "at", "phase", "verification", "failureCode"], "Progress event");
  if (type !== "progress") throw new MaintenanceError("JOURNAL_CORRUPT", "Unknown maintenance event.");
  return { type, at: maintenanceTime(v.at), phase: phase(v.phase), verification: verification(v.verification), failureCode: failure(v.failureCode) };
}
function samePin(a: MaintenanceReleasePin | null, b: MaintenanceReleasePin): boolean {
  return a?.releaseId === b.releaseId && a.manifestSha256 === b.manifestSha256;
}
export class MaintenanceTransaction {
  readonly hostInstanceId = randomUUID();
  readonly #commands = new Map<string, Extract<Event, { type: "request" }> & { readonly acceptedRevision: number }>();
  #phase: MaintenancePhase = "prepared";
  #updatedAt = "";
  #requested: Extract<Event, { type: "request" }> | null = null;
  #verified: MaintenanceReleasePin | null = null;
  #failure: FailureCode | null = null;
  #revision = 0;
  #crossedStop = false;
  #candidateStartAuthorized = false;
  #recovered = false;
  #externalRouteOwner: "main" | "maintenance" | "released" = "main";
  readonly #connectionCommands = new Map<string, Extract<Event, { type: "release-connection" | "recover-connection" }>>();
  #queue = Promise.resolve();
  private constructor(readonly journal: MaintenanceJournal, readonly now: () => number) {}
  static async open(journal: MaintenanceJournal, now: () => number = Date.now): Promise<MaintenanceTransaction> {
    const transaction = new MaintenanceTransaction(journal, now);
    try {
      if (journal.events.length === 0) {
        if (journal.manifest.schemaVersion !== "scr.maintenance-manifest/v2") {
          throw new MaintenanceError("LEGACY_TRANSACTION_READ_ONLY", "New maintenance transactions require an original, candidate and compatible rollback image.");
        }
        transaction.#assertLifetime();
        await journal.append({ type: "created", at: transaction.#time() } satisfies Event);
      } else transaction.#recovered = true;
      for (const event of journal.events) transaction.#apply(parseEvent(event));
      return transaction;
    } catch (error) { await journal.close(); throw error; }
  }
  get manifest(): MaintenanceManifest { return this.journal.manifest; }
  #time(): string { return new Date(Math.max(this.now(), Date.parse(this.#updatedAt) || 0)).toISOString(); }
  #assertLifetime(): void {
    if (this.now() < Date.parse(this.manifest.createdAt) - 60_000 || this.now() > Date.parse(this.manifest.expiresAt)) {
      throw new MaintenanceError("AUTHORIZATION_EXPIRED", "The fixed maintenance transaction is outside its authorized time window.");
    }
  }
  #assertAction(action: MaintenanceAction): void {
    if (this.#externalRouteOwner === "released") throw new MaintenanceError("TRANSACTION_CLOSED", "The verified connection has already returned to the main runtime.");
    if (this.#requested !== null) throw new MaintenanceError("ACTION_PENDING", "A maintenance action is already pending.");
    if (action === "abort" && (this.#crossedStop || TERMINAL.has(this.#phase))) throw new MaintenanceError("ROLLBACK_REQUIRED", "The stop boundary was crossed; use rollback for this transaction.");
    if (action === "rollback" && (!this.#crossedStop || this.#phase === "rolled-back" || this.#phase === "restored-original" || this.#phase === "aborted" || this.#phase === "rolling-back")) {
      throw new MaintenanceError("ROLLBACK_UNAVAILABLE", "This transaction cannot request rollback in its current phase.");
    }
  }
  #assertProgress(event: Extract<Event, { type: "progress" }>): void {
    if (event.phase === "aborted" && this.#crossedStop) throw new MaintenanceError("ROLLBACK_REQUIRED", "The stop boundary requires restoration, not a pre-stop abort.");
    if (event.phase === "stopping" && this.#crossedStop) throw new MaintenanceError("INVALID_TRANSITION", "The transaction already crossed its stop boundary.");
    if (this.#phase === "maintenance-ready" && event.phase === "switching" && !this.#crossedStop) throw new MaintenanceError("INVALID_TRANSITION", "Stop the main runtime before replacing its image.");
    if (this.#phase === "stopping" && event.phase === "maintenance-ready" && this.#externalRouteOwner !== "main") throw new MaintenanceError("INVALID_TRANSITION", "The maintenance route was already acquired.");
    if (event.phase === "rolling-back" && !this.#crossedStop) throw new MaintenanceError("ROLLBACK_UNAVAILABLE", "The transaction has not crossed its stop boundary.");
    if (event.phase === "restored-original" && this.#candidateStartAuthorized) throw new MaintenanceError("CANDIDATE_MAY_HAVE_STARTED", "A candidate authorized to open the profile requires the compatible rollback image.");
    if (!NEXT[this.#phase].includes(event.phase)) throw new MaintenanceError("INVALID_TRANSITION", "Maintenance progress cannot skip or reverse this boundary.");
    if (this.#requested?.action === "abort" && !["aborted", "failed"].includes(event.phase)) throw new MaintenanceError("ACTION_PENDING", "The accepted abort must be handled before proceeding.");
    if (this.#requested?.action === "rollback" && !["rolling-back", "failed"].includes(event.phase)) throw new MaintenanceError("ACTION_PENDING", "The accepted rollback must be handled before proceeding.");
    const expected = event.phase === "succeeded" || event.phase === "verified" ? this.manifest.candidate
      : event.phase === "aborted" || event.phase === "restored-original" ? maintenanceOriginalPin(this.manifest)
      : event.phase === "rolled-back" ? this.manifest.rollback : null;
    if (expected !== null && !samePin(event.verification, expected)) throw new MaintenanceError("VERIFICATION_REQUIRED", "Completion requires the exact pinned release to be verified by the local worker.");
    if (expected === null && event.verification !== null) throw new MaintenanceError("INVALID_INPUT", "Release verification only belongs to a terminal outcome.");
    if ((event.phase === "failed") !== (event.failureCode !== null)) throw new MaintenanceError("INVALID_INPUT", "Failure evidence must match the recorded phase.");
  }
  #apply(event: Event): void {
    if (this.#revision === 0) {
      if (event.type !== "created") throw new MaintenanceError("JOURNAL_CORRUPT", "Maintenance journal must start with creation.");
    } else {
      if (event.type === "created" || Date.parse(event.at) < Date.parse(this.#updatedAt)) throw new MaintenanceError("JOURNAL_CORRUPT", "Maintenance event ordering is invalid.");
      if (event.type === "request") {
        if (event.expectedRevision !== this.#revision || this.#commands.has(event.requestId) || this.#connectionCommands.has(event.requestId)) throw new MaintenanceError("JOURNAL_CORRUPT", "Maintenance request fence is invalid.");
        this.#assertAction(event.action);
        this.#requested = event; this.#commands.set(event.requestId, { ...event, acceptedRevision: this.#revision + 1 });
      } else if (event.type === "release-connection" || event.type === "recover-connection") {
        if (event.expectedRevision !== this.#revision || this.#commands.has(event.requestId) || this.#connectionCommands.has(event.requestId)) {
          throw new MaintenanceError("INVALID_TRANSITION", "Connection ownership lost its transaction fence.");
        }
        if (event.type === "release-connection") {
          if (this.#externalRouteOwner !== "maintenance" || !RELEASE_READY.has(this.#phase)) throw new MaintenanceError("INVALID_TRANSITION", "Connection release requires an exactly verified image.");
          this.#externalRouteOwner = "released";
        } else {
          if (this.#externalRouteOwner !== "released" || this.#phase !== "verified") throw new MaintenanceError("INVALID_TRANSITION", "Recovery requires a verified candidate awaiting connection confirmation.");
          this.#externalRouteOwner = "maintenance"; this.#phase = "rolling-back"; this.#verified = null; this.#failure = null; this.#requested = null;
        }
        this.#connectionCommands.set(event.requestId, event);
      } else {
        this.#assertProgress(event); this.#phase = event.phase; this.#verified = event.verification; this.#failure = event.failureCode;
        if (event.phase === "stopping") this.#crossedStop = true;
        if (event.phase === "starting") this.#candidateStartAuthorized = true;
        if (event.phase === "maintenance-ready") this.#externalRouteOwner = "maintenance";
        if (event.phase === "rolling-back" || TERMINAL.has(event.phase) || event.phase === "failed") this.#requested = null;
      }
    }
    this.#updatedAt = event.at; this.#revision += 1;
  }
  status(transactionId: string): MaintenanceStatus {
    if (maintenanceIdentifier(transactionId, "transaction") !== this.manifest.transactionId) throw new MaintenanceError("TRANSACTION_MISMATCH", "This host owns a different maintenance transaction.");
    return { schemaVersion: "scr.maintenance-status/v1", transactionId, revision: this.#revision, phase: this.#phase,
      updatedAt: this.#updatedAt, expiresAt: this.manifest.expiresAt,
      ...(this.manifest.schemaVersion === "scr.maintenance-manifest/v2" ? { original: { ...this.manifest.original } } : {}), candidate: { ...this.manifest.candidate }, rollback: { ...this.manifest.rollback },
      requestedAction: this.#requested?.action ?? null, requestedBy: this.#requested?.requestId ?? null,
      verifiedRelease: this.#verified === null ? null : { ...this.#verified }, failureCode: this.#failure,
      stopBoundaryCrossed: this.#crossedStop,
      candidateStartAuthorized: this.#candidateStartAuthorized,
      recoveryRequired: this.#recovered && (!TERMINAL.has(this.#phase) || this.#externalRouteOwner === "maintenance"), externalRouteOwner: this.#externalRouteOwner, hostInstanceId: this.hostInstanceId, chatContinuity: "not-yet-validated" };
  }
  #serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(() => {
      if (this.manifest.schemaVersion !== "scr.maintenance-manifest/v2") {
        throw new MaintenanceError("LEGACY_TRANSACTION_READ_ONLY", "A legacy transaction can be inspected but cannot drive a new image or database transition.");
      }
      return operation();
    }); this.#queue = result.then(() => undefined, () => undefined); return result;
  }
  request(action: MaintenanceAction, input: unknown): Promise<{ readonly accepted: true; readonly duplicate: boolean; readonly acceptedRevision: number; readonly execution: "awaiting-local-worker"; readonly status: MaintenanceStatus }> {
    return this.#serial(async () => {
      if (action !== "abort" && action !== "rollback") throw new MaintenanceError("INVALID_INPUT", "Unknown maintenance action.");
      const v = maintenanceRecord(input, ["transactionId", "expectedRevision", "requestId"], "Maintenance command");
      const transactionId = maintenanceIdentifier(v.transactionId, "transaction"), requestId = maintenanceIdentifier(v.requestId, "request");
      const expectedRevision = revision(v.expectedRevision);
      this.status(transactionId);
      if (this.#connectionCommands.has(requestId)) throw new MaintenanceError("REPLAY_CONFLICT", "The request ID belongs to a local connection transition.");
      const previous = this.#commands.get(requestId);
      if (previous !== undefined) {
        if (previous.action !== action || previous.expectedRevision !== expectedRevision) throw new MaintenanceError("REPLAY_CONFLICT", "The request ID already belongs to a different command.");
        return { accepted: true, duplicate: true, acceptedRevision: previous.acceptedRevision, execution: "awaiting-local-worker", status: this.status(transactionId) };
      }
      this.#assertLifetime();
      if (expectedRevision !== this.#revision) throw new MaintenanceError("STALE_REVISION", "Read the current maintenance status before issuing a command.");
      this.#assertAction(action);
      const event: Event = { type: "request", at: this.#time(), action, requestId, expectedRevision };
      const acceptedRevision = await this.journal.append(event); this.#apply(event);
      return { accepted: true, duplicate: false, acceptedRevision, execution: "awaiting-local-worker", status: this.status(transactionId) };
    });
  }
  /** Only the locally authenticated fixed worker may report effects; remote MCP has no progress tool. */
  recordProgress(input: unknown): Promise<MaintenanceStatus> {
    return this.#serial(async () => {
      const v = maintenanceRecord(input, ["transactionId", "expectedRevision", "phase", "verification", "failureCode"], "Worker progress");
      const transactionId = maintenanceIdentifier(v.transactionId, "transaction"); this.status(transactionId);
      if (revision(v.expectedRevision) !== this.#revision) throw new MaintenanceError("STALE_REVISION", "Worker progress lost its transaction fence.");
      const event: Event = { type: "progress", at: this.#time(), phase: phase(v.phase), verification: verification(v.verification), failureCode: failure(v.failureCode) };
      if (["handoff-pending", "retirement-pending", "stopping", "switching", "starting", "verifying", "verified", "succeeded"].includes(event.phase)) this.#assertLifetime();
      this.#assertProgress(event);
      await this.journal.append(event); this.#apply(event); return this.status(transactionId);
    });
  }
  #connectionCommand(type: "release-connection" | "recover-connection", input: unknown): MaintenanceCommand & { readonly duplicate: boolean } {
    const v = maintenanceRecord(input, ["transactionId", "expectedRevision", "requestId"], "Connection ownership");
    const transactionId = maintenanceIdentifier(v.transactionId, "transaction"), requestId = maintenanceIdentifier(v.requestId, "request");
    const expectedRevision = revision(v.expectedRevision); this.status(transactionId);
    const previous = this.#connectionCommands.get(requestId);
    if (previous !== undefined) {
      if (previous.type !== type || previous.expectedRevision !== expectedRevision) throw new MaintenanceError("REPLAY_CONFLICT", "The connection request ID already belongs to another transition.");
      return { transactionId, requestId, expectedRevision, duplicate: true };
    }
    if (this.#commands.has(requestId)) throw new MaintenanceError("REPLAY_CONFLICT", "The request ID already belongs to a maintenance command.");
    if (this.#requested !== null) throw new MaintenanceError("ACTION_PENDING", "The accepted abort or rollback must be executed before returning the connection.");
    if (type === "release-connection" ? this.#externalRouteOwner !== "maintenance" || !RELEASE_READY.has(this.#phase)
      : this.#externalRouteOwner !== "released" || this.#phase !== "verified") throw new MaintenanceError("INVALID_TRANSITION", "The verified transaction cannot change connection ownership in this phase.");
    if (expectedRevision !== this.#revision) throw new MaintenanceError("STALE_REVISION", "Read the current connection owner before changing it.");
    return { transactionId, requestId, expectedRevision, duplicate: false };
  }
  validateConnectionRelease(input: unknown): MaintenanceCommand & { readonly duplicate: boolean } {
    return this.#connectionCommand("release-connection", input);
  }
  validateConnectionRecovery(input: unknown): MaintenanceCommand & { readonly duplicate: boolean } {
    return this.#connectionCommand("recover-connection", input);
  }
  /** A fixed local recovery worker must first stop the exact failed candidate. */
  recoverConnection(input: unknown): Promise<MaintenanceStatus> {
    return this.#serial(async () => {
      const command = this.validateConnectionRecovery(input);
      if (command.duplicate) return this.status(command.transactionId);
      const event: Event = { type: "recover-connection", at: this.#time(), requestId: command.requestId, expectedRevision: command.expectedRevision };
      await this.journal.append(event); this.#apply(event); return this.status(command.transactionId);
    });
  }
  /** The local worker calls this only after the maintenance connector has stopped. */
  releaseConnection(input: unknown): Promise<MaintenanceStatus> {
    return this.#serial(async () => {
      const command = this.validateConnectionRelease(input);
      if (command.duplicate) return this.status(command.transactionId);
      const event: Event = { type: "release-connection", at: this.#time(), requestId: command.requestId, expectedRevision: command.expectedRevision };
      await this.journal.append(event); this.#apply(event); return this.status(command.transactionId);
    });
  }
  async close(): Promise<void> { await this.#queue; await this.journal.close(); }
}
