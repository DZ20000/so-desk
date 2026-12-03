import { useRun, cancelRunRequest } from "../../state/runs.js";
import { useFeatureState } from "../../state/feature-state.js";
import { intents } from "../../state/router.js";
import { Button, EmptyState, PaneHeader, Tabs, TabList, Tab, TabPanel, InfoBar } from "../../ui/index.js";
import { ActionFailure, CopyButton, ReadFailure, TextOutput, useDeveloperContext, useDeveloperOperation } from "./common.js";
import { runActive } from "./models.js";
import { useT } from "./messages.js";
export function RunOutput({ runId, active, owner }: { runId: string | null; active: boolean; owner: "python" | "workflow" }) {
  const t = useT(); const ctx = useDeveloperContext(active);
  const record = useRun(runId, { active: active && ctx.running });
  const [tab, setTab] = useFeatureState<string>("developer:" + owner + ":output-tab:" + ctx.draftScope, "stdout");
  const operation = useDeveloperOperation(ctx.scope, owner + ":cancel:" + runId);
  const run = record.data;
  const state = run?.cancelRequested && runActive(run.state) ? t("cancelling") : run ? t(run.state) : "";
  return <section className="developer-run-output">
    <PaneHeader title={t("output")} meta={run ? state + (run.exitCode === null ? "" : " · " + t("exit", { code: run.exitCode })) : undefined}
      actions={<div className="developer-inline">
        <Button variant="ghost" size="sm" isDisabled={runId === null} onPress={() => { if (runId) intents.openRun(runId); }}>{t("details")}</Button>
        <Button variant="ghost" size="sm" onPress={intents.openRuns}>{t("allRuns")}</Button>
        <Button variant="secondary" size="sm" busy={operation.locked} isDisabled={!ctx.running || !run || !runActive(run.state) || run.cancelRequested}
          data-testid={owner + "-cancel"} onPress={() => {
            if (runId) void operation.perform(() => cancelRunRequest(runId));
          }}>{t("cancel")}</Button>
      </div>}/>
    <ReadFailure error={record.error} retry={() => void record.refetch()}/><ActionFailure error={operation.error}/>
    {run ? <>
      {run.outputTruncated && <InfoBar tone="info">{t("truncated")}</InfoBar>}
      <Tabs selectedKey={tab} onSelectionChange={key => setTab(String(key))} className="developer-output-tabs">
        <div className="developer-inline developer-spread"><TabList aria-label={t("output")} size="compact"><Tab id="stdout">stdout</Tab><Tab id="stderr">stderr</Tab></TabList>
          <CopyButton text={tab === "stderr" ? run.stderr : run.stdout}/></div>
        {(["stdout", "stderr"] as const).map(stream => <TabPanel key={stream} id={stream} className="developer-output-panel">
          <TextOutput identity={owner + ":" + run.id + ":" + stream} label={stream} value={run[stream] || t("noOutput")}/>
        </TabPanel>)}
      </Tabs>
    </> : <EmptyState title={record.isPending && runId ? t("loading") : t("outputEmpty")}/>}
  </section>;
}
