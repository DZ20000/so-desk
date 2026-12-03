import type { ReactElement } from "react";
import type { DesktopTaskSummary } from "../../../shared.js";
import { useNow } from "../../i18n/index.js";
import { intents } from "../../state/router.js";
import { Select } from "../../ui/index.js";
import { useConversationLayoutT } from "./conversation-layout-messages.js";
import { taskNavigation } from "./model.js";
import { useTaskWorkspace } from "./queries.js";

/** Reads the shell-owned task cache; changing this choice only changes the open conversation. */
export function CompanionTaskSwitcher({ taskId, task }: {
  readonly taskId: string;
  readonly task: DesktopTaskSummary | null;
}): ReactElement {
  const t = useConversationLayoutT();
  const now = useNow(10_000);
  const workspace = useTaskWorkspace();
  const navigation = taskNavigation(workspace.entries, { currentTaskId: taskId, now });
  const options = [
    ...navigation.eligibleGroups.current.map(entry => ({ entry, group: t("tasks.companion.current") })),
    ...navigation.eligibleGroups.attention.map(entry => ({ entry, group: t("tasks.companion.attention") })),
  ].map(({ entry, group }) => ({
    value: entry.task.id,
    label: entry.task.title,
    description: group + " · " + (entry.task.agent.name?.trim() || entry.task.agent.id || t("tasks.companion.unassigned")),
  }));
  if (!options.some(option => option.value === taskId)) options.unshift({
    value: taskId,
    label: task?.title || navigation.anchor?.task.title || t("tasks.companion.loading"),
    description: t("tasks.companion.open"),
  });
  return <div className="tasks-companion-switcher" data-testid="companion-task-switcher">
    <Select label={t("tasks.companion.switch")} labelHidden value={taskId} options={options}
      testId="companion-task-select" onChange={id => intents.openTask(id)} />
    <span className="tasks-companion-counts" data-testid="companion-task-counts">
      {t("tasks.companion.counts", { current: navigation.counts.current, attention: navigation.counts.attention })}
    </span>
  </div>;
}
