import type { ReactElement } from "react";
import { projectTaskExecution, taskExecutionElapsedMs, type DesktopTaskExecution } from "../../../shared.js";
import { formatDateTime, useNow } from "../../i18n/index.js";
import { useRuntimeState } from "../../state/runtime-state.js";
import { StatusGlyph } from "../../ui/index.js";
import { useTaskExecutionT } from "./execution-messages.js";

export function formatExecutionDuration(milliseconds: number): string {
  const seconds = Math.floor(Math.max(0, milliseconds) / 1000);
  const minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes % 60)}:${pad(seconds % 60)}` : `${pad(minutes)}:${pad(seconds % 60)}`;
}
interface Props { readonly execution: DesktopTaskExecution | null | undefined; readonly compact?: boolean }

function ClockView({ execution, compact, now }: Props & { readonly now: number }): ReactElement | null {
  const t = useTaskExecutionT();
  const runtime = useRuntimeState();
  let round = projectTaskExecution(execution, now);
  if (round?.state === "running" && runtime !== null && runtime.phase !== "running") {
    round = { ...round, state: "offline", reason: "runtime-stopped",
      elapsedMs: taskExecutionElapsedMs(round, Date.parse(round.lastObservedAt)), runningSince: null, runningUntil: null };
  }
  if (round === null) return compact ? null : <div className="tasks-column tasks-statusline" data-testid="task-execution-clock" data-execution-state="unconfirmed">
    <StatusGlyph kind="unfinished" /><span>{t("tasks.execution.resumable")} · {t("tasks.execution.noEvidence")}</span>
  </div>;
  const elapsed = taskExecutionElapsedMs(round, now), duration = formatExecutionDuration(elapsed);
  const source = round.source === "native-turn" ? "native" : "observed";
  const title = t(`tasks.execution.${source}Origin`, { time: formatDateTime(round.startedAt) }) +
    (round.reason === "observation-expired" ? " " + t("tasks.execution.expired") : "");
  const state = round.state === "offline" ? round.reason === "observation-expired" ? "unconfirmed" : "offline"
    : round.state === "paused" ? "paused" : round.state === "finished" ? "finished" : null;
  const label = [state === null ? null : t(`tasks.execution.${state}`), t(`tasks.execution.${source}`, { duration })].filter(Boolean).join(" · ");
  const time = <time dateTime={`PT${Math.floor(elapsed / 1000)}S`}>{duration}</time>;
  if (compact) return <span className="tasks-row-age" title={title} aria-label={label} data-testid="task-execution-clock"
    data-execution-state={round.state} data-execution-source={round.source}>
    {round.state === "paused" ? t("tasks.execution.paused") + " " : null}{time}
  </span>;
  return <div className="tasks-column tasks-statusline" title={title} data-testid="task-execution-clock"
    data-execution-state={round.state} data-execution-source={round.source}>
    <StatusGlyph kind={round.state === "running" ? "live" : "unfinished"} />
    <span className="tasks-statusline-text"><span>{label}</span><span className="tasks-statusline-detail">
      {round.state === "running" ? t(`tasks.execution.${source}Short`) : t("tasks.execution.retained")}
    </span></span>
  </div>;
}
function RunningClock(props: Props): ReactElement | null {
  const now = useNow(1000);
  return <ClockView {...props} now={now} />;
}
/** Only active clocks subscribe to the shared one-second ticker. Frozen rows keep their elapsed value. */
export function TaskExecutionClock(props: Props): ReactElement | null {
  return props.execution?.state === "running" ? <RunningClock {...props} /> : <ClockView {...props} now={Date.now()} />;
}
