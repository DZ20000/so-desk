import "../styles/foundation.css";
import "../styles/tokens.css";
import "../ui/index.js";
import { I18nProvider } from "@lingui/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { i18n } from "../i18n/index.js";
import { assertDocumentNonce } from "../platform/csp.js";
import { takeRendererHandoff } from "../platform/bridge.js";
import { queryClient } from "../state/query.js";
import { initializeWindowContext, isTaskWindow } from "../platform/window-context.js";
import { initializeTaskViewState } from "../features/tasks/ui-state.js";
import { startRouter, startWorkbenchTaskRouting } from "../state/router.js";
import { startRuntimeStateSync } from "../state/runtime-state.js";
import { applyStartupUiSettings } from "../state/ui-settings.js";
import { App } from "./App.js";

export interface MountOptions {
  readonly requireNonce?: boolean | undefined;
  /** Remains active after the first commit; the shell owns the independent recovery view. */
  readonly onFatal?: ((error: unknown) => void) | undefined;
}

interface MountSession {
  root: Root | null;
  stop: (() => void) | null;
  disposed: boolean;
  failed: boolean;
  committed: boolean;
  failure: unknown;
  reject: (error: unknown) => void;
}

let mounted: MountSession | null = null;

function dispose(session: MountSession): void {
  if (session.disposed) return;
  session.disposed = true;
  if (mounted === session) mounted = null;
  const { root, stop } = session;
  session.root = null;
  session.stop = null;
  try { stop?.(); } catch (error) { console.error("Sovereign UI subscription cleanup failed.", error); }
  try { root?.unmount(); } catch (error) { console.error("Sovereign UI root cleanup failed.", error); }
  if (!session.committed && !session.failed) session.reject(new Error("The interface mount was cancelled."));
}

/** Resolves after the first real commit. Fatal recovery remains active for the whole mount. */
export async function mount(container: HTMLElement, options: MountOptions = {}): Promise<void> {
  if (mounted !== null) throw new Error("The Sovereign interface is already mounted.");
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const committed = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  // A setup failure can happen before the final await; the original promise still rejects.
  void committed.catch(() => undefined);
  const session: MountSession = { root: null, stop: null, disposed: false, failed: false,
    committed: false, failure: undefined, reject };
  mounted = session;
  const fatal = (error: unknown): void => {
    if (session.failed || session.disposed) return;
    session.failed = true;
    session.failure = error;
    reject(error);
    try { options.onFatal?.(error); }
    catch (recoveryError) { console.error("Sovereign UI recovery display failed.", recoveryError); }
    // componentDidCatch may run inside a commit. Dispose after React unwinds, never remount.
    queueMicrotask(() => { dispose(session); });
  };
  try {
    if (options.requireNonce === true) assertDocumentNonce();
    await initializeWindowContext();
    initializeTaskViewState();
    const handoff = isTaskWindow() ? null : takeRendererHandoff();
    await applyStartupUiSettings();
    if (session.disposed) throw new Error("The interface mount was cancelled.");
    startRouter(handoff);
    const stopRuntime = startRuntimeStateSync();
    const stopTaskRouting = startWorkbenchTaskRouting();
    session.stop = () => { stopTaskRouting(); stopRuntime(); };
    session.root = createRoot(container, { onUncaughtError: fatal });
    session.root.render(
      <StrictMode>
        <I18nProvider i18n={i18n}>
          <QueryClientProvider client={queryClient}>
            <App handoff={handoff} onCommitted={() => {
              if (session.failed || session.disposed || session.committed) return;
              session.committed = true;
              resolve();
            }} onFatal={fatal} />
          </QueryClientProvider>
        </I18nProvider>
      </StrictMode>,
    );
    await committed;
    if (session.failed) throw session.failure;
  } catch (error) {
    fatal(error);
    dispose(session);
    throw error;
  }
}

export function unmount(): void {
  if (mounted !== null) dispose(mounted);
}
