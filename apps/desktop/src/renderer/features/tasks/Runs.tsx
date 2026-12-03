import { useState, type ReactElement, type ReactNode } from "react";
import type { DesktopRunState, DesktopRunSummary } from "../../../shared.js";
import { formatDateTime, formatRelative, useNow } from "../../i18n/index.js";
import { copyText } from "../../platform/clipboard.js";
import { notify } from "../../state/notify.js";
import { intents } from "../../state/router.js";
import { cancelRunRequest, useRun } from "../../state/runs.js";
import { runTaskId } from "../../task-run-scope.js";
import { Button, EmptyState, IconButton, InfoBar, Skeleton, StatusGlyph, Tab, TabList, TabPanel, Tabs, rovingListKeyDown, type StatusKind } from "../../ui/index.js";
import { useTaskBrowserT } from "./browser-messages.js";

const GLYPH: Readonly<Record<DesktopRunState, StatusKind>> = {
  queued: "unfinished", running: "live", succeeded: "ok", failed: "failed", cancelled: "history", "timed-out": "failed", interrupted: "warning",
};
const ACTIVE: ReadonlySet<DesktopRunState> = new Set(["queued", "running"]);

/** `context` is an association the caller resolved from the run's own task ID, such as the project name. */
export function RunRow({ run, selected, onOpen, context }: { readonly run: DesktopRunSummary; readonly selected: boolean; readonly onOpen: (id: string) => void; readonly context?: string | undefined }): ReactElement {
  const t = useTaskBrowserT();
  const now = useNow(5000);
  const meta = [
    t(`tasks.runs.kind.${run.kind}`),
    formatRelative(run.startedAt ?? run.createdAt, now),
    run.durationMs === null ? null : t("tasks.runs.duration", { seconds: (run.durationMs / 1000).toFixed(1) }),
    run.exitCode === null ? null : t("tasks.runs.exit", { code: run.exitCode }),
  ].filter(Boolean).join(" · ");
  return (
    <button type="button" className="sv-row tasks-run-row" data-roving-item="" data-run-id={run.id} aria-current={selected ? "true" : undefined} onClick={() => onOpen(run.id)}>
      <StatusGlyph kind={GLYPH[run.state]} />
      <span className="tasks-row-text">
        <span className="tasks-row-title sv-truncate" title={run.label}>{run.label}</span>
        <span className="tasks-row-secondary sv-truncate">{context === undefined ? null : <span className="tasks-run-context">{context} · </span>}{t(`tasks.runs.state.${run.state}`)} · {meta}</span>
      </span>
    </button>
  );
}

export function RunList({ runs, selectedId, onOpen, label, contextForRun }: {
  readonly runs: readonly DesktopRunSummary[]; readonly selectedId: string | null; readonly onOpen: (id: string) => void; readonly label: string;
  readonly contextForRun?: ((run: DesktopRunSummary) => string | undefined) | undefined;
}): ReactElement {
  return (
    <div className="tasks-run-list" role="list" aria-label={label} onKeyDown={rovingListKeyDown}>
      {runs.map((run) => <div role="listitem" key={run.id}><RunRow run={run} selected={run.id === selectedId} onOpen={onOpen} context={contextForRun?.(run)} /></div>)}
    </div>
  );
}

/** One run's record and output. Opening it or switching output never re-runs anything. */
export function RunDetail({ runId, active, showTaskLink, actions }: { readonly runId: string; readonly active: boolean; readonly showTaskLink: boolean; readonly actions?: ReactNode | undefined }): ReactElement {
  const t = useTaskBrowserT();
  const query = useRun(runId, { active });
  const [stream, setStream] = useState<"stdout" | "stderr">("stdout");
  const [cancelling, setCancelling] = useState(false);
  const run = query.data;
  if (run === undefined) {
    return query.isError ? <InfoBar tone="error">{t("tasks.runs.detailFailed")}</InfoBar> : <Skeleton lines={4} />;
  }
  const taskId = runTaskId(run);
  const canCancel = ACTIVE.has(run.state) && !run.cancelRequested;
  const cancel = () => {
    if (cancelling) return;
    setCancelling(true);
    void cancelRunRequest(run.id)
      .catch((error: unknown) => notify({ tone: "error", message: t("tasks.runs.cancelFailed", { error: error instanceof Error ? error.message : String(error) }) }))
      .finally(() => setCancelling(false));
  };
  const output = stream === "stdout" ? run.stdout : run.stderr;
  return (
    <section className="tasks-run-detail" aria-label={run.label}>
      <header className="tasks-run-head">
        <StatusGlyph kind={GLYPH[run.state]} />
        <div className="tasks-row-text">
          <h3 className="tasks-run-title sv-truncate" title={run.label}>{run.label}</h3>
          <span className="tasks-row-secondary">
            {[t(`tasks.runs.state.${run.state}`), formatDateTime(run.startedAt ?? run.createdAt),
              run.durationMs === null ? null : t("tasks.runs.duration", { seconds: (run.durationMs / 1000).toFixed(1) }),
              run.exitCode === null ? null : t("tasks.runs.exit", { code: run.exitCode })].filter(Boolean).join(" · ")}
          </span>
        </div>
        <div className="tasks-run-actions">
          {showTaskLink && taskId !== null ? <Button size="sm" variant="ghost" onPress={() => intents.openTask(taskId)}>{t("tasks.runs.openTask")}</Button> : null}
          {run.cancelRequested && ACTIVE.has(run.state) ? <span className="tasks-muted">{t("tasks.runs.cancelRequested")}</span> : null}
          {canCancel ? <Button size="sm" variant="danger-ghost" busy={cancelling} onPress={cancel}>{t("tasks.runs.cancel")}</Button> : null}
          {actions}
        </div>
      </header>
      <Tabs selectedKey={stream} onSelectionChange={setStream}>
        <TabList size="compact" aria-label={run.label} end={
          <IconButton icon="copy" size="sm" label={t("tasks.runs.copy")} isDisabled={output.length === 0}
            onPress={() => { void copyText(output).then((ok) => { if (!ok) notify({ tone: "error", message: t("tasks.runs.copy") }); }); }} />
        }>
          <Tab id="stdout">{t("tasks.runs.stdout")}</Tab>
          <Tab id="stderr">{t("tasks.runs.stderr")}</Tab>
        </TabList>
        {(["stdout", "stderr"] as const).map((id) => (
          <TabPanel key={id} id={id} className="tasks-run-output-panel">
            {run.outputTruncated ? <p className="tasks-muted">{t("tasks.runs.truncated")}</p> : null}
            {(id === "stdout" ? run.stdout : run.stderr).length === 0
              ? <p className="tasks-muted">{t("tasks.runs.noOutput")}</p>
              : <pre className="tasks-run-output" tabIndex={0}>{id === "stdout" ? run.stdout : run.stderr}</pre>}
          </TabPanel>
        ))}
      </Tabs>
    </section>
  );
}

export function RunsEmpty({ failed }: { readonly failed: boolean }): ReactElement {
  const t = useTaskBrowserT();
  return failed ? <InfoBar tone="error">{t("tasks.runs.failed")}</InfoBar> : <EmptyState icon="history" title={t("tasks.runs.empty")} />;
}
