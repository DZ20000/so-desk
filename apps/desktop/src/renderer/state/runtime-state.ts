import type { DesktopRuntimeState } from "../../shared.js";
import { desktopApi } from "../platform/bridge.js";
import { createStore, documentVisible, useStore } from "./store.js";
import { readUiSettings } from "./ui-settings.js";

interface RuntimeStatus { readonly state: DesktopRuntimeState | null; readonly error: string | null; readonly epoch: number }
const runtime = createStore<RuntimeStatus>({ state: null, error: null, epoch: 0 });

/**
 * Increments when a pushed or operation-returned state is accepted. A read that started before
 * such a state is stale. Among reads, the most recently started completed read wins.
 */
let externalVersion = 0;
let readSequence = 0;
let newestAcceptedRead = 0;
let activeOwner = 0;
let lifecycleSignature: string | null = null;

/**
 * The epoch changes on real lifecycle transitions (phase, endpoint, credential generation or
 * workspace). Results captured under one epoch must not be applied after it changed. Draft
 * identity should use runtimeScope(), which stays stable across a restart in the same workspace.
 */
function signature(state: DesktopRuntimeState): string {
  return [state.phase, state.endpoint ?? "", state.credentialGeneration, state.workspaceRoot ?? "", state.activeDesktopWorkspace?.id ?? ""].join("|");
}

/** Accepts a pushed state or the state returned by an explicit operation. */
export function acceptRuntimeState(state: DesktopRuntimeState): void {
  externalVersion += 1;
  commit(state);
}

function commit(state: DesktopRuntimeState): void {
  const next = signature(state);
  const changed = lifecycleSignature !== null && next !== lifecycleSignature;
  lifecycleSignature = next;
  runtime.set((current) => ({ state, error: null, epoch: changed ? current.epoch + 1 : current.epoch }));
}

async function read(isCurrent: () => boolean): Promise<void> {
  const versionAtStart = externalVersion;
  const sequence = ++readSequence;
  try {
    const state = await desktopApi().getState();
    if (!isCurrent() || externalVersion !== versionAtStart || sequence < newestAcceptedRead) return;
    newestAcceptedRead = sequence;
    commit(state);
  } catch (error) {
    if (!isCurrent() || externalVersion !== versionAtStart || sequence < newestAcceptedRead) return;
    runtime.set((current) => ({ ...current, error: error instanceof Error ? error.message : String(error) }));
  }
}

/** Reads the current state; ignored if a newer pushed, returned or read state arrived meanwhile. */
export async function refreshRuntimeState(): Promise<void> {
  await read(() => true);
}

/**
 * Called by the application root: one push subscription plus visible-only polling. Only the
 * newest owner stays alive; a disposed owner never accepts results or rearms its timer.
 */
export function startRuntimeStateSync(): () => void {
  const owner = ++activeOwner;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const alive = () => !disposed && owner === activeOwner;
  const unsubscribe = desktopApi().onStateChanged((state) => { if (alive()) acceptRuntimeState(state); });
  const schedule = () => {
    if (!alive()) return;
    timer = setTimeout(async () => {
      timer = null;
      if (alive() && documentVisible()) await read(alive);
      schedule();
    }, readUiSettings().saved.refreshIntervalMs);
  };
  void read(alive);
  schedule();
  return () => {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    if (timer !== null) { clearTimeout(timer); timer = null; }
  };
}

export function useRuntimeStateStatus(): RuntimeStatus { return useStore(runtime); }
export function useRuntimeState(): DesktopRuntimeState | null { return useStore(runtime).state; }
export function readRuntimeState(): DesktopRuntimeState | null { return runtime.get().state; }
export function useRuntimeEpoch(): number { return useStore(runtime).epoch; }
export function readRuntimeEpoch(): number { return runtime.get().epoch; }

/** Query-key scope: asynchronous results belong to the workspace that requested them. */
export function runtimeScope(state: DesktopRuntimeState | null): string {
  if (state === null) return "none";
  return `${state.workspaceRoot ?? "no-root"}|${state.activeDesktopWorkspace?.id ?? "global"}`;
}
