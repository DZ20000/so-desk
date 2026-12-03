import { resolve } from "node:path";
import { readMaintenanceMainHandoff } from "./maintenance-main-handoff.js";
import { readMaintenanceMainIntent, writeMaintenanceMainIntent, maintenanceIntentScope, type MaintenanceConnectionIntent } from "./maintenance-main-intent.js";
import { maintenanceExternalTrafficAllowed, readMaintenanceOwner } from "./maintenance-owner.js";
import { writeMaintenanceMainReady, type MaintenanceMainObservation } from "./maintenance-main-ready.js";

export interface MainMaintenanceHooks {
  readonly enqueue: (operation: () => Promise<void>) => Promise<void>;
  readonly wantsTunnel: () => boolean;
  readonly setMessage: (message: string | null) => void;
  readonly suspend: () => Promise<void>;
  readonly resume: (wantsTunnel: () => boolean) => Promise<void>;
  readonly observe: () => MaintenanceMainObservation | null;
}

/** Serializes main-host handoff with its ordinary work; the owner marker grants no new authority. */
export class MainMaintenanceCoordinator {
  readonly #userDataPath: string;
  readonly #hooks: MainMaintenanceHooks;
  #timer: NodeJS.Timeout | null = null;
  #wasBlocked = false;
  #resumeTunnel = false;
  #intentCaptured = false;
  #userStopped = false;
  #suspended = false;
  #stopped = false;
  #queued = false;
  #nextRetryAt = 0;
  #intentScope: string | null = null;
  #handoffScope: string | null = null;
  #pendingIntent: { connection: MaintenanceConnectionIntent; tunnel: boolean | null } | null = null;
  #intentWrite: Promise<void> = Promise.resolve();
  #intentInvalid = false;

  constructor(userDataPath: string, hooks: MainMaintenanceHooks) {
    this.#userDataPath = resolve(userDataPath);
    this.#hooks = hooks;
  }

  /** In-memory operator intent remains authoritative even without a maintenance marker. */
  get connectionDesired(): boolean { return !this.#userStopped && !this.#stopped; }

  async allowsExternalTraffic(): Promise<boolean> {
    try { await this.flushRequestedIntent(); } catch { this.#intentInvalid = true; }
    const intent = await readMaintenanceMainIntent(this.#userDataPath);
    const state = await readMaintenanceOwner(this.#userDataPath);
    if (state.kind === "held" || state.kind === "released") {
      const scope = maintenanceIntentScope(state.owner);
      if (this.#intentScope !== null && scope !== this.#intentScope && this.#pendingIntent === null) {
        this.#userStopped = false;
        this.#intentCaptured = false;
        this.#resumeTunnel = false;
        this.#handoffScope = null;
      }
      this.#intentScope = scope;
    }
    const currentScope = state.kind === "held" || state.kind === "released" ? maintenanceIntentScope(state.owner) : null;
    const handoff = state.kind === "held" ? await readMaintenanceMainHandoff(this.#userDataPath) : null;
    this.#intentInvalid = this.#pendingIntent !== null || intent.kind === "invalid" || intent.scope !== currentScope ||
      handoff?.kind === "invalid" || (handoff !== null && handoff.scope !== currentScope);
    if (intent.kind === "stopped" && !this.#intentInvalid) this.#userStopped = true;
    if (intent.kind === "resume" && !this.#intentInvalid) this.#userStopped = false;
    // Consume only while held; an ordinary later startup must not replay a released handoff.
    if (!this.#intentInvalid && handoff?.kind === "captured" && this.#handoffScope !== currentScope) {
      this.#handoffScope = currentScope;
      this.#intentCaptured = true;
      this.#resumeTunnel = !this.#userStopped && handoff.resumeTunnel;
    }
    if (!this.#intentInvalid && this.#intentCaptured && typeof intent.tunnelIntent === "boolean")
      this.#resumeTunnel = !this.#userStopped && intent.tunnelIntent;
    const stoppedIntent = intent.kind === "stopped" && !this.#intentInvalid;
    if (!this.#intentInvalid && !stoppedIntent && maintenanceExternalTrafficAllowed(state)) return true;
    this.#wasBlocked = true;
    if (!this.#intentCaptured) {
      this.#intentCaptured = true;
      this.#resumeTunnel = !this.#userStopped && (intent.tunnelIntent ?? this.#hooks.wantsTunnel());
    }
    this.#hooks.setMessage(stoppedIntent
      ? "Independent maintenance preserved the operator's stopped connection intent."
      : state.kind === "invalid" || this.#intentInvalid
      ? "Independent maintenance ownership cannot be verified; external connections are paused."
      : "Independent maintenance currently owns the external connection; local health remains available.");
    return false;
  }

  requestStart(tunnel = false): void {
    const stopped = this.#userStopped;
    this.#userStopped = false;
    this.#pendingIntent = { connection: "resume", tunnel: tunnel ? true : stopped ? false : this.#pendingIntent?.tunnel ?? null };
    if (tunnel && this.#intentCaptured) this.#resumeTunnel = true;
  }

  requestStop(): void {
    this.#userStopped = true;
    this.#pendingIntent = { connection: "stopped", tunnel: false };
    this.#resumeTunnel = false;
  }

  async flushRequestedIntent(): Promise<void> {
    const requested = this.#pendingIntent;
    if (requested === null) return;
    const operation = this.#intentWrite.catch(() => {}).then(async () => {
      if (this.#pendingIntent !== requested) return;
      if (!await writeMaintenanceMainIntent(this.#userDataPath, requested.connection, this.#intentCaptured || this.#wasBlocked, requested.tunnel))
        throw new Error("Independent maintenance connection intent could not be saved; external connections remain paused.");
      if (this.#pendingIntent === requested) this.#pendingIntent = null;
    });
    this.#intentWrite = operation;
    await operation;
  }

  start(): void {
    if (this.#timer !== null || this.#stopped) return;
    this.#timer = setInterval(() => this.#schedule(), 1_000);
    this.#timer.unref();
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
  }

  #schedule(): void {
    if (this.#stopped || this.#queued || Date.now() < this.#nextRetryAt) return;
    this.#queued = true;
    void this.#hooks.enqueue(() => this.#reconcile()).catch(() => {
      this.#wasBlocked = true;
      this.#nextRetryAt = Date.now() + 5_000;
      console.warn("Independent maintenance routing reconciliation failed; the next owned check will retry.");
    }).finally(() => { this.#queued = false; });
  }

  async #reconcile(): Promise<void> {
    if (this.#stopped) return;
    try {
      if (!await this.allowsExternalTraffic()) {
        if (!this.#suspended) {
          await this.#hooks.suspend();
          // A resolved stop must mean actual owned-child exit, never a timer.
          this.#suspended = true;
        }
        return;
      }
      if (!this.#wasBlocked) return;
      this.#wasBlocked = false;
      this.#suspended = false;
      this.#hooks.setMessage(null);
      // Read the intent after awaited connection restoration: an operator stop wins.
      await this.#hooks.resume(() => this.#resumeTunnel);
      if (!this.#wasBlocked) {
        this.#resumeTunnel = false;
        this.#intentCaptured = false;
      }
    } finally {
      const observation = this.#stopped || this.#pendingIntent !== null || this.#intentInvalid ? null : this.#hooks.observe();
      if (observation !== null) await writeMaintenanceMainReady(this.#userDataPath, {
        ...observation, connectionIntent: this.#userStopped ? "stopped" : "resume",
      });
    }
  }
}
