import type { ReactElement } from "react";
import { Conversation } from "../../features/tasks/Conversation.js";
import { ToastRegion } from "../../ui/index.js";
import { Band } from "./Band.js";
import "../../features/tasks/tasks.css";
import "../../features/tasks/conversation.css";
import "./shell.css";

/** One fixed Task shares the host, while its route, focus and drafts stay inside this renderer. */
export function TaskWindowShell({ taskId }: { readonly taskId: string }): ReactElement {
  return <div className="shell" data-testid="app-root" data-ui-mode="simple" data-window-kind="task" data-task-id={taskId}>
    <Band route={{ id: "tasks", view: "tasks", taskId }} mode="simple" rail={false} />
    <div className="shell-body">
      <main className="shell-main">
        <div className="shell-routes">
          <div className="shell-route" data-testid="route-content">
            <Conversation taskId={taskId} active mode="simple" />
          </div>
        </div>
      </main>
    </div>
    <ToastRegion />
  </div>;
}
