import { useSyncExternalStore } from "react";

/** A minimal external store for module-level state shared by React and plain TypeScript. */
export interface Store<T> {
  get(): T;
  set(next: T | ((previous: T) => T)): void;
  subscribe(listener: () => void): () => void;
}

export function createStore<T>(initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      const resolved = typeof next === "function" ? (next as (previous: T) => T)(value) : next;
      if (Object.is(resolved, value)) return;
      value = resolved;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function useStore<T>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

const visibility = createStore<boolean>(typeof document === "undefined" ? true : document.visibilityState === "visible");
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => visibility.set(document.visibilityState === "visible"));
}
/** True while the window is visible; polling stops when it is hidden. */
export function useDocumentVisible(): boolean {
  return useStore(visibility);
}
export function documentVisible(): boolean {
  return visibility.get();
}
