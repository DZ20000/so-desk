import { useState, type ReactElement } from "react";
import type { Route } from "../../state/router.js";
import { AllRuns } from "./AllRuns.js";
import { TaskConversations } from "./TaskConversations.js";
import { TaskBrowser } from "./TaskBrowser.js";
import "./tasks.css";
import "./conversation.css";

export { TaskBandContext } from "./BandContext.js";

type TasksRoute = Extract<Route, { id: "tasks" }>;

/**
 * Browser, conversation and runs share one route. Each part mounts on first use and then stays
 * mounted while hidden, so filters, scroll, caret and in-flight sends survive switching views.
 * The conversation is keyed by task ID: another task never reuses this task's view state.
 */
export function TasksPage({ route, active, mode }: { readonly route: TasksRoute; readonly active: boolean; readonly mode: "full" | "simple" }): ReactElement {
  const taskId = route.view === "tasks" ? route.taskId ?? null : null;
  const showRuns = route.view === "runs";
  const showBrowser = route.view === "tasks" && taskId === null;
  const [lastTaskId, setLastTaskId] = useState<string | null>(taskId);
  const [seen, setSeen] = useState({ browser: showBrowser, runs: showRuns });
  if (taskId !== null && taskId !== lastTaskId) setLastTaskId(taskId);
  if ((showBrowser && !seen.browser) || (showRuns && !seen.runs)) setSeen({ browser: seen.browser || showBrowser, runs: seen.runs || showRuns });
  return (
    <section className="tasks-page" data-layout="fill">
      {seen.browser ? (
        <div className="tasks-pane" hidden={!showBrowser} inert={!showBrowser}><TaskBrowser active={active && showBrowser} mode={mode} /></div>
      ) : null}
      {seen.runs ? (
        <div className="tasks-pane" hidden={!showRuns} inert={!showRuns}>
          <AllRuns active={active && showRuns} {...(route.runId === undefined ? {} : { runId: route.runId })} />
        </div>
      ) : null}
      {lastTaskId === null ? null : (
        <div className="tasks-pane" hidden={taskId === null} inert={taskId === null}>
          <TaskConversations taskId={taskId} lastTaskId={lastTaskId} active={active && taskId !== null} mode={mode} />
        </div>
      )}
    </section>
  );
}
