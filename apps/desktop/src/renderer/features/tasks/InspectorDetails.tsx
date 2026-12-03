import { useEffect, useRef, useState, type ReactElement } from "react";
import type { DesktopTaskSummary } from "../../../shared.js";
import { formatDateTime } from "../../i18n/index.js";
import { copyText } from "../../platform/clipboard.js";
import { useActionLock } from "../../state/feature-state.js";
import { notify } from "../../state/notify.js";
import { navigate, readRoute } from "../../state/router.js";
import { taskBoardAgentPresence } from "../../task-board-model.js";
import { Button, IconButton, InfoBar } from "../../ui/index.js";
import { useTaskBrowserT } from "./browser-messages.js";
import { useInspectorT } from "./inspector-messages.js";
import { useTasksT } from "./messages.js";
import { taskBoardState } from "./model.js";
import { useCachedTaskDetail } from "./queries.js";
import { TaskContributors } from "./TaskContributors.js";
import { ProjectWorkspaceDialog } from "./ProjectWorkspaceDialog.js";
import { openProjectTerminal, type ProjectTerminalOutcome } from "./project-terminal.js";

type Problem = Exclude<ProjectTerminalOutcome["kind"], "opened" | "changed" | "uncertain">;

function ProjectTerminal({ task }: { readonly task: DesktopTaskSummary }): ReactElement {
  const ti = useInspectorT();
  const lock = useActionLock(`tasks:project-terminal:${task.id}`);
  const [problem, setProblem] = useState<{ readonly kind: Problem; readonly error?: string } | null>(null);
  const [choosing, setChoosing] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const inferred = task.source === "inferred";
  const open = () => {
    setProblem(null);
    void lock.run(async () => {
      const outcome = await openProjectTerminal(task, () => { const route = readRoute(); return route.id === "tasks" && route.taskId === task.id; });
      if (outcome.kind === "opened") { navigate({ id: "terminal", sessionId: outcome.sessionId }); return; }
      if (outcome.kind === "changed") { notify({ tone: "warning", message: ti("tasks.terminal.changed") }); return; }
      if (outcome.kind === "uncertain") { notify({ tone: "error", message: ti("tasks.terminal.failed", { error: outcome.error }) }); return; }
      if (mounted.current) setProblem(outcome.kind === "read-failed" ? { kind: outcome.kind, error: outcome.error } : { kind: outcome.kind });
    });
  };
  const text = problem === null ? null : problem.kind === "runtime-down" ? ti("tasks.terminal.runtimeDown")
    : problem.kind === "inactive" ? ti("tasks.terminal.inactive") : problem.kind === "inferred" ? ti("tasks.terminal.inferred")
      : ti("tasks.terminal.readFailed", { error: problem.error ?? "" });
  return (
    <div className="tasks-details-terminal">
      <Button size="sm" icon="terminal" busy={lock.locked} isDisabled={inferred} onPress={open} data-testid="task-open-terminal">{ti("tasks.terminal.open")}</Button>
      <p className="tasks-muted">{inferred ? ti("tasks.terminal.inferred") : ti("tasks.terminal.hint")}</p>
      {text === null ? null : (
        <InfoBar tone="warning" data-testid="task-open-terminal-feedback"
          action={problem?.kind === "inactive" ? <Button size="sm" onPress={() => setChoosing(true)}>{ti("tasks.terminal.chooseDirectory")}</Button> : undefined}>
          {text}
        </InfoBar>
      )}
      {choosing ? <ProjectWorkspaceDialog project={{ id: task.projectId, name: task.projectName }} onClose={() => { setChoosing(false); setProblem(null); }} /> : null}
    </div>
  );
}

/** What carries over and what doesn't, stated from recorded facts only. */
function Continuity({ task }: { readonly task: DesktopTaskSummary }): ReactElement {
  const ti = useInspectorT();
  const assigned = task.source !== "inferred" && task.agent.id !== null;
  const online = assigned && taskBoardAgentPresence(task) === "online";
  return (
    <section className="tasks-details-continuity" aria-labelledby={`continuity-${task.id}`}>
      <h3 id={`continuity-${task.id}`} className="sv-group-title">{ti("tasks.continuity.title")}</h3>
      <ul className="tasks-details-notes">
        <li>{ti("tasks.continuity.history")}</li>
        <li>{ti("tasks.continuity.transcript")}</li>
        <li>{!assigned ? ti("tasks.continuity.unassigned") : online ? ti("tasks.continuity.online", { agent: task.agent.name ?? task.agent.id ?? "" }) : ti("tasks.continuity.notOnline")}</li>
      </ul>
    </section>
  );
}

export function DetailsPanel({ task }: { readonly task: DesktopTaskSummary }): ReactElement {
  const t = useTaskBrowserT();
  const tt = useTasksT();
  const detail = useCachedTaskDetail(task.id);
  const rows: readonly (readonly [string, string, boolean])[] = [
    [t("tasks.details.task"), task.id, true],
    [t("tasks.details.project"), task.projectName, false],
    [t("tasks.details.status"), tt(`tasks.state.${taskBoardState(task)}`), false],
    [t("tasks.details.category"), t(`tasks.category.${task.category}`), false],
    [t("tasks.details.source"), t(`tasks.source.${task.source}`), false],
    [t("tasks.details.agent"), task.agent.name ?? task.agent.id ?? "—", false],
    [t("tasks.details.created"), formatDateTime(task.createdAt), false],
    [t("tasks.details.updated"), formatDateTime(task.updatedAt), false],
    ...(task.completedAt === null ? [] : [[t("tasks.details.completed"), formatDateTime(task.completedAt), false] as const]),
    [t("tasks.details.messages"), String(task.messageCount), false],
  ];
  const copyRoot = () => {
    void copyText(task.projectRoot).then((ok) => notify(ok ? { tone: "success", message: tt("tasks.list.copied") } : { tone: "error", message: tt("tasks.list.copyFailed") }));
  };
  return (
    <div className="tasks-details">
      <dl className="tasks-details-list">
        {rows.map(([label, value, mono]) => (
          <div key={label} className="tasks-details-row"><dt>{label}</dt><dd className={mono ? "sv-mono" : undefined}>{value}</dd></div>
        ))}
        <div className="tasks-details-row">
          <dt>{t("tasks.details.root")}</dt>
          <dd className="tasks-details-root">
            <span className="sv-mono">{task.projectRoot}</span>
            <IconButton icon="copy" size="sm" label={t("tasks.details.copyRoot")} onPress={copyRoot} />
          </dd>
        </div>
      </dl>
      <TaskContributors taskId={task.id} participants={detail?.participants} />
      <ProjectTerminal task={task} />
      <Continuity task={task} />
    </div>
  );
}
