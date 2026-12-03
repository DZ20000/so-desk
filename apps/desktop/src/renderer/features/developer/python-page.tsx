import type { DesktopPythonCapabilities, DesktopRunRecord } from "../../../shared.js";
import { invokeTool } from "../../platform/bridge.js";
import { useFeatureState } from "../../state/feature-state.js";
import { useRuns, invalidateRuns, runQueryKey } from "../../state/runs.js";
import { queryClient } from "../../state/query.js";
import { Button, Disclosure, IconButton, Pane, PaneHeader, Select, TextArea, TextField } from "../../ui/index.js";
import { ActionFailure, PermissionDetails, ReadFailure, RuntimeNotice, ToolToolbar, useDeveloperContext, useDeveloperOperation, useExternalRefresh, useToolQuery } from "./common.js";
import { CodeEditor } from "./code-editor.js";
import { RunOutput } from "./run-output.js";
import { pythonInput, runActive } from "./models.js";
import { useT } from "./messages.js";

const INITIAL_SOURCE = 'from pathlib import Path\n\nfor path in sorted(Path(".").iterdir()):\n    print(path.name)\n';
export function PythonPage({ active }: { active: boolean }) {
  const t = useT(); const ctx = useDeveloperContext(active);
  const [draft, setDraft] = useFeatureState("developer:python:draft:" + ctx.draftScope,
    { code: INITIAL_SOURCE, cwd: "", timeout: "120", artifacts: "" });
  const [selected, setSelected] = useFeatureState<string | null>("developer:python:run:" + ctx.scope, null);
  const caps = useToolQuery<DesktopPythonCapabilities>("python.capabilities", active && ctx.running, ctx.scope);
  const runs = useRuns({ active: active && ctx.running, limit: 100 });
  const pythonRuns = runs.data?.filter(run => run.kind === "python") ?? [];
  const selectedId = selected ?? pythonRuns.find(run => runActive(run.state))?.id ?? pythonRuns[0]?.id ?? null;
  const operation = useDeveloperOperation(ctx.scope, "python:start");
  useExternalRefresh(ctx.scope, "python.", () => void invalidateRuns());
  const run = () => void operation.perform(() => invokeTool<DesktopRunRecord>("python.start",
    pythonInput(draft.code, draft.cwd, draft.timeout, draft.artifacts)), result => {
    setSelected(result.id); queryClient.setQueryData(runQueryKey(result.id), result); void invalidateRuns();
  });
  const refresh = () => { void caps.refetch(); void runs.refetch(); };
  return <section className="developer-page" data-layout="fill" data-testid="developer-python">
    <ToolToolbar available={caps.data?.available} label={caps.data?.available ? t("pythonAvailable") : caps.isPending ? t("loading") : t("pythonUnavailable")}
      actions={<IconButton icon="sync" label={t("refresh")} onPress={refresh} isDisabled={!ctx.running || caps.isFetching}/>}/>
    <RuntimeNotice running={ctx.running}/><ReadFailure error={caps.error ?? runs.error} retry={refresh}/><ActionFailure error={operation.error}/>
    <div className="developer-workbench developer-python-grid">
      <div className="developer-editor-column">
        <section className="developer-editor-pane"><PaneHeader title="script.py" meta={t("pythonSource")}/>
          <CodeEditor identity={"python:" + ctx.draftScope} language="python" value={draft.code}
            onChange={code => setDraft(p => ({ ...p, code }))} label={t("pythonSource")} active={active} testId="python-code"/>
        </section>
        <RunOutput runId={selectedId} active={active} owner="python"/>
        <footer className="developer-footer"><p className="developer-caption">{t("pythonHint")}</p>
          <Button variant="primary" busy={operation.locked} isDisabled={!ctx.running || caps.data?.available !== true || !draft.code.trim()}
            onPress={run} data-testid="python-run">{t("run")}</Button></footer>
      </div>
      <Pane title={t("runConfiguration")}>
        <div className="developer-config">
          <TextField label={t("cwd")} value={draft.cwd} onChange={cwd => setDraft(p => ({ ...p, cwd }))} mono description={t("relativePath")}/>
          <TextField label={t("timeout")} type="number" value={draft.timeout} onChange={timeout => setDraft(p => ({ ...p, timeout }))}/>
          <TextArea label={t("artifacts")} value={draft.artifacts} onChange={artifacts => setDraft(p => ({ ...p, artifacts }))} mono rows={2} description={t("artifactsHint")}/>
          <Select label={t("output")} value={selectedId ?? ""} onChange={setSelected}
            options={pythonRuns.map(r => ({ value: r.id, label: r.label + " · " + t(r.state) }))} isDisabled={pythonRuns.length === 0}/>
          <Disclosure title={t("posture")} variant="inline"><p className="developer-detail">{t("pythonPosture")}</p>
            <dl className="developer-facts"><dt>Python</dt><dd>{caps.data?.implementation ?? "—"} {caps.data?.version}</dd>
              <dt>{t("executable")}</dt><dd className="developer-mono">{caps.data?.launcher ?? "—"}</dd></dl></Disclosure>
          <PermissionDetails/>
        </div>
      </Pane>
    </div>
  </section>;
}
