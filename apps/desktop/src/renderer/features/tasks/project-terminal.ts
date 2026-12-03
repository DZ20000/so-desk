import type { DesktopTaskSummary, DesktopTerminalSession } from "../../../shared.js";
import { desktopApi, invokeTool } from "../../platform/bridge.js";
import { readRuntimeEpoch, readRuntimeState } from "../../state/runtime-state.js";

/** Same initial size as the Terminal page's defaults. */
const COLUMNS = 120;
const ROWS = 32;

export type ProjectTerminalOutcome =
  | { readonly kind: "opened"; readonly sessionId: string }
  | { readonly kind: "inferred" | "runtime-down" | "inactive" }
  | { readonly kind: "read-failed"; readonly error: string }
  | { readonly kind: "changed" }
  | { readonly kind: "uncertain"; readonly error: string };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Called only from the explicit “Open terminal here” click. It reads the current prerequisites,
 * never switches a directory, and creates one session in the project's active working directory
 * (cwd "" is that directory's root, as in the previous renderer). A result that returns after the
 * runtime or the open task changed is reported, not opened.
 */
export async function openProjectTerminal(task: Pick<DesktopTaskSummary, "id" | "projectId" | "source">, stillOpen: () => boolean): Promise<ProjectTerminalOutcome> {
  if (task.source === "inferred") return { kind: "inferred" };
  const runtime = readRuntimeState();
  if (runtime === null || runtime.phase !== "running") return { kind: "runtime-down" };
  const epoch = readRuntimeEpoch();
  const active = runtime.activeDesktopWorkspace ?? null;
  if (active === null || active.projectId !== task.projectId) return { kind: "inactive" };
  try {
    const workspaces = await desktopApi().readProjectWorkspaces(task.projectId);
    const current = readRuntimeState()?.activeDesktopWorkspace ?? null;
    if (workspaces.activeWorkspaceId !== active.id || workspaces.selectedWorkspaceId !== active.id || current?.id !== active.id) return { kind: "inactive" };
  } catch (error) {
    return { kind: "read-failed", error: message(error) };
  }
  if (readRuntimeEpoch() !== epoch || !stillOpen()) return { kind: "changed" };
  let session: DesktopTerminalSession;
  try {
    session = await invokeTool<DesktopTerminalSession>("terminal.session.create", { cwd: "", columns: COLUMNS, rows: ROWS });
  } catch (error) {
    return { kind: "uncertain", error: message(error) };
  }
  // The epoch also changes when the active workspace changes, so this rejects a result for another directory.
  if (readRuntimeEpoch() !== epoch || !stillOpen()) return { kind: "changed" };
  return { kind: "opened", sessionId: session.id };
}
