import { Component, useEffect, useLayoutEffect, useRef, type ErrorInfo, type ReactElement, type ReactNode } from "react";
import type { DesktopRendererHandoff } from "../../shared.js";
import { readWindowContext } from "../platform/window-context.js";
import { TaskWindowShell } from "./shell/TaskWindowShell.js";
import { Shell } from "./shell/Shell.js";

interface AppProps {
  readonly handoff: DesktopRendererHandoff | null;
  readonly onCommitted: () => void;
  readonly onFatal: (error: unknown) => void;
}

/** Signals readiness from the last effect of the first commit, after the handoff scroll is restored. */
function CommitSignal({ handoff, onCommitted }: { readonly handoff: DesktopRendererHandoff | null; readonly onCommitted: () => void }): null {
  const signalled = useRef(false);
  useLayoutEffect(() => {
    if (handoff === null || handoff.scrollTop <= 0) return;
    const content = document.querySelector<HTMLElement>('[data-testid="route-content"]:not([hidden]) [data-handoff-scroll]');
    if (content !== null) content.scrollTop = handoff.scrollTop;
  }, [handoff]);
  useEffect(() => {
    if (signalled.current) return;
    signalled.current = true;
    onCommitted();
  }, [onCommitted]);
  return null;
}

interface BoundaryState { readonly failed: boolean }

/** Reports every fatal render to the mount lifetime, including failures after the first commit. */
class RecoveryBoundary extends Component<{ readonly onFatal: (error: unknown) => void; readonly children: ReactNode }, BoundaryState> {
  override state: BoundaryState = { failed: false };
  static getDerivedStateFromError(): BoundaryState { return { failed: true }; }
  override componentDidCatch(error: unknown, _info: ErrorInfo): void { this.props.onFatal(error); }
  override render(): ReactNode { return this.state.failed ? null : this.props.children; }
}

export function App({ handoff, onCommitted, onFatal }: AppProps): ReactElement {
  const context = readWindowContext();
  return (
    <RecoveryBoundary onFatal={onFatal}>
      {context.kind === "task" ? <TaskWindowShell taskId={context.taskId} /> : <Shell />}
      <CommitSignal handoff={handoff} onCommitted={onCommitted} />
    </RecoveryBoundary>
  );
}
