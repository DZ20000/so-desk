import { useCallback, useSyncExternalStore } from "react";

/**
 * In-memory feature state that survives route changes, collapsed panels, background refreshes and
 * unmounts. It is cleared by a page reload and is never written to storage, so protected values
 * may live here but must never be logged.
 */
const values = new Map<string, unknown>();
const listeners = new Map<string, Set<() => void>>();

function emit(key: string): void {
  for (const listener of [...(listeners.get(key) ?? [])]) listener();
}

function subscribe(key: string, listener: () => void): () => void {
  let set = listeners.get(key);
  if (set === undefined) { set = new Set(); listeners.set(key, set); }
  set.add(listener);
  return () => { set.delete(listener); };
}

export function readFeatureState<T>(key: string): T | undefined {
  return values.get(key) as T | undefined;
}

export function writeFeatureState<T>(key: string, value: T): void {
  if (Object.is(values.get(key), value)) return;
  values.set(key, value);
  emit(key);
}

export function clearFeatureState(key: string): void {
  if (!values.has(key)) return;
  values.delete(key);
  emit(key);
}

export function useFeatureState<T>(key: string, initial: T | (() => T)): [T, (next: T | ((previous: T) => T)) => void] {
  if (!values.has(key)) values.set(key, typeof initial === "function" ? (initial as () => T)() : initial);
  const value = useSyncExternalStore(
    useCallback((listener: () => void) => subscribe(key, listener), [key]),
    () => values.get(key) as T,
  );
  const update = useCallback((next: T | ((previous: T) => T)) => {
    const previous = values.get(key) as T;
    writeFeatureState(key, typeof next === "function" ? (next as (previous: T) => T)(previous) : next);
  }, [key]);
  return [value, update];
}

const locks = new Map<string, boolean>();
/** Rejects a second submission while the first is in flight; the lock survives route changes. */
export function useActionLock(key: string): { locked: boolean; run<R>(action: () => Promise<R>): Promise<R | undefined> } {
  const lockKey = `lock:${key}`;
  const locked = useSyncExternalStore(
    useCallback((listener: () => void) => subscribe(lockKey, listener), [lockKey]),
    () => locks.get(lockKey) === true,
  );
  const run = useCallback(async <R,>(action: () => Promise<R>): Promise<R | undefined> => {
    if (locks.get(lockKey) === true) return undefined;
    locks.set(lockKey, true);
    emit(lockKey);
    try { return await action(); } finally { locks.set(lockKey, false); emit(lockKey); }
  }, [lockKey]);
  return { locked, run };
}

export function isActionLocked(key: string): boolean {
  return locks.get(`lock:${key}`) === true;
}
