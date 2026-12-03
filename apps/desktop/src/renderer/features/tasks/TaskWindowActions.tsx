import { useState, type ReactElement } from "react";
import { isTaskWindow, taskWindows } from "../../platform/window-context.js";
import { notify } from "../../state/notify.js";
import { Button } from "../../ui/index.js";
import { requestTaskComparison } from "./comparison-state.js";
import { useTaskWindowT } from "./task-window-messages.js";
import "./task-windows.css";

/** Independent windows and in-page comparison are separate view actions; neither sends work. */
export function TaskWindowActions({ taskId, paired = false }: { readonly taskId: string; readonly paired?: boolean }): ReactElement | null {
  const t = useTaskWindowT();
  const [busy, setBusy] = useState(false);
  const bridge = taskWindows();
  if (isTaskWindow()) return null;
  const open = async () => {
    if (busy || bridge === null) return;
    setBusy(true);
    try { await bridge.open(taskId, { beside: false }); }
    catch { notify({ tone: "error", message: t("taskWindow.failed") }); }
    finally { setBusy(false); }
  };
  return <div className="tasks-window-actions">
    {bridge === null ? null : <Button size="sm" variant="ghost" isDisabled={busy} data-testid="task-open-window" onPress={() => { void open(); }}>{t("taskWindow.open")}</Button>}
    {paired ? null : <Button size="sm" variant="ghost" data-testid="task-open-beside" onPress={() => requestTaskComparison(taskId)}>{t("taskWindow.beside")}</Button>}
  </div>;
}

export function TaskWindowReturn({ taskId }: { readonly taskId: string }): ReactElement {
  const t = useTaskWindowT();
  const [busy, setBusy] = useState(false);
  const open = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const bridge = taskWindows();
      if (bridge === null) throw new Error("Task window navigation is unavailable.");
      await bridge.showInWorkbench(taskId);
    } catch { notify({ tone: "error", message: t("taskWindow.returnFailed") }); }
    finally { setBusy(false); }
  };
  return <Button size="sm" variant="ghost" icon="chevron-left" isDisabled={busy}
    data-testid="task-window-workbench" onPress={() => { void open(); }}>{t("taskWindow.workbench")}</Button>;
}
