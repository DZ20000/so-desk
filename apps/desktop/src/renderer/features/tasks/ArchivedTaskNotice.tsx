import type { ReactElement } from "react";
import type { DesktopTaskDetail } from "../../../shared.js";
import { isTaskWindow } from "../../platform/window-context.js";
import { notify } from "../../state/notify.js";
import { Button, InfoBar } from "../../ui/index.js";
import { useTaskOrganizationT } from "./organization-messages.js";
import { supportsTaskOrganization, useTaskOrganizationMutation } from "./organization-queries.js";
import { errorMessage } from "./queries.js";
import "./task-organization.css";

export function ArchivedTaskNotice({ task }: { readonly task: DesktopTaskDetail["task"] }): ReactElement {
  const t = useTaskOrganizationT();
  const apply = useTaskOrganizationMutation();
  const canRestore = !isTaskWindow() && supportsTaskOrganization();
  return <div className="tasks-archived-notice" data-testid="task-archived-notice">
    <div className="tasks-archived-notice-main">
      <p className="tasks-organization-note">{t("organization.readOnly")}</p>
      {canRestore ? <Button size="sm" variant="secondary" data-testid="task-archived-restore" busy={apply.isPending}
        onPress={() => apply.mutate({ mode: "apply", operation: "restore", projectId: task.projectId,
          tasks: [{ taskId: task.id, expectedUpdatedAt: task.updatedAt }] },
          { onSuccess: () => notify({ tone: "success", message: t("organization.restored") }) })}>{t("organization.restore")}</Button> : null}
    </div>
    {isTaskWindow() ? <p className="tasks-organization-note" data-testid="task-archived-workbench">{t("organization.restoreInWorkbench")}</p>
      : !canRestore ? <p className="tasks-organization-note">{t("organization.unsupported")}</p> : null}
    {apply.error !== null ? <InfoBar tone="error">{t("organization.failed", { error: errorMessage(apply.error) ?? "" })}</InfoBar> : null}
  </div>;
}
