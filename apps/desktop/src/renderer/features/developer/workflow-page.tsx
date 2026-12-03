import { useLayoutEffect, useRef } from "react";
import type { DesktopRunRecord, DesktopWorkflowStep } from "../../../shared.js";
import { invokeTool } from "../../platform/bridge.js";
import { useFeatureState } from "../../state/feature-state.js";
import { invalidateRuns, runQueryKey } from "../../state/runs.js";
import { queryClient } from "../../state/query.js";
import { intents } from "../../state/router.js";
import { Button, Disclosure, EmptyState, IconButton, InfoBar, MenuButton, Pane, Select, TextArea, TextField } from "../../ui/index.js";
import { ActionFailure, PermissionDetails, ReadFailure, RuntimeNotice, ToolToolbar, explainError,
  useDeveloperContext, useDeveloperOperation, useExternalRefresh, useToolQuery } from "./common.js";
import { CodeEditor } from "./code-editor.js";
import { changeStructure, defaultStep, editStep, initialWorkflow, makeEntries, parseSteps, parseTemplates, undoWorkflow, workflowInput, type StepEntry } from "./workflow-model.js";
import { useT, type Translator } from "./messages.js";

export function WorkflowsPage({ active }: { active: boolean }) {
  const t = useT(); const ctx = useDeveloperContext(active);
  const [draft, setDraft] = useFeatureState("developer:workflow:draft:" + ctx.draftScope, initialWorkflow);
  const [options, setOptions] = useFeatureState("developer:workflow:options:" + ctx.draftScope, { cwd: "", timeout: "300", jsonOpen: false });
  const templatesQuery = useToolQuery<readonly unknown[]>("workflow.templates", active && ctx.running, ctx.scope);
  const templates = parseTemplates(templatesQuery.data ?? []);
  const operation = useDeveloperOperation(ctx.scope, "workflow:start");
  const [runId, setRunId] = useFeatureState<string | null>("developer:workflow:run:" + ctx.scope, null);
  const page = useRef<HTMLElement>(null);
  useExternalRefresh(ctx.scope, "workflow.");
  let validation: string | null = null;
  try { parseSteps(draft.json); } catch (error) { validation = explainError(error, t); }
  const invalidJson = validation !== null && draft.json !== JSON.stringify(draft.entries.map(entry => entry.value), null, 2);
  useLayoutEffect(() => {
    if (!active || !draft.focusId) return;
    page.current?.querySelector<HTMLElement>('[data-step-id="' + CSS.escape(draft.focusId) + '"]')
      ?.querySelector<HTMLElement>('[role="combobox"], button[aria-haspopup="listbox"], textarea')?.focus();
  }, [draft.focusId, active, draft.entries]);
  const structuralChange = (entries: readonly StepEntry[], focusId: string | null, label = draft.label) =>
    setDraft(current => changeStructure(current, entries, focusId, label));
  const add = (kind: string) => {
    if (draft.entries.length >= 20 || !["validation", "terminal", "python"].includes(kind)) return;
    const entry = { id: crypto.randomUUID(), value: defaultStep(kind as DesktopWorkflowStep["kind"]) };
    structuralChange([...draft.entries, entry], entry.id);
  };
  const updateJson = (json: string) => setDraft(current => {
    try {
      const steps = parseSteps(json);
      return { ...current, json, entries: steps.map((value, index) => ({ id: current.entries[index]?.id ?? crypto.randomUUID(), value })), undo: null, focusId: null };
    } catch { return { ...current, json, undo: null, focusId: null }; }
  });
  const start = () => void operation.perform(() => invokeTool<DesktopRunRecord>("workflow.start", workflowInput(draft, options.cwd, options.timeout)),
    result => { setRunId(result.id); queryClient.setQueryData(runQueryKey(result.id), result); void invalidateRuns(); });
  return <section ref={page} className="developer-page" data-layout="fill" data-testid="developer-workflows">
    <ToolToolbar available={validation === null} label={validation === null ? t("valid") : t("invalid")} level={draft.entries.every(e => e.value.kind === "validation") ? "L2" : "L3"}
      actions={<IconButton icon="sync" label={t("refresh")} isDisabled={!ctx.running || templatesQuery.isFetching} onPress={() => void templatesQuery.refetch()}/>}/>
    <RuntimeNotice running={ctx.running}/><ReadFailure error={templatesQuery.error} retry={() => void templatesQuery.refetch()}/><ActionFailure error={operation.error}/>
    <div className="developer-workbench developer-workflow-grid">
      <Pane title={t("templates")} meta={String(templates.length)}>
        <div className="developer-session-list" data-testid="scroll-region" data-region="workflow-templates">
          {templates.length ? templates.map(template => <button type="button" key={template.id} className="sv-row developer-session-row" data-template-id={template.id}
            aria-pressed={template.label === draft.label && JSON.stringify(template.steps) === JSON.stringify(draft.entries.map(e => e.value))}
            onClick={() => { const entries = makeEntries(template.steps); structuralChange(entries, entries[0]?.id ?? null, template.label); }}>
            <span className="developer-row-copy"><strong>{template.label}</strong><small>{t("steps", { count: template.steps.length })}</small></span>
          </button>) : <EmptyState title={templatesQuery.isPending && ctx.running ? t("loading") : t("noTemplates")}/>}
        </div>
      </Pane>
      <div className="developer-workflow-main">
        <div className="developer-workflow-editor" data-testid="scroll-region" data-region="workflow-editor">
          <div className="developer-fields"><TextField label={t("workflowLabel")} value={draft.label} onChange={label => setDraft(p => ({ ...p, label, undo: null }))} isRequired/>
            <TextField label={t("cwd")} value={options.cwd} onChange={cwd => setOptions(p => ({ ...p, cwd }))} mono/>
            <TextField label={t("timeout")} type="number" value={options.timeout} onChange={timeout => setOptions(p => ({ ...p, timeout }))}/></div>
          <div className="developer-inline developer-spread">
            <span className="developer-group-title">{t("steps", { count: draft.entries.length })}</span>
            <div className="developer-inline"><Button variant="ghost" icon="history" isDisabled={draft.undo === null} onPress={() => setDraft(undoWorkflow)} data-testid="workflow-undo">{t("undo")}</Button>
              <MenuButton showLabel label={t("addStep")} data-testid="workflow-add-step"
                items={(["validation", "terminal", "python"] as const).map(kind => ({ id: kind, label: t(kind), disabled: draft.entries.length >= 20 || invalidJson }))} onAction={add}/></div>
          </div>
          {validation && <InfoBar tone="warning">{validation}</InfoBar>}
          <div className="developer-workflow-steps">
            {draft.entries.map((entry, index) => <WorkflowStep key={entry.id} entry={entry} index={index} count={draft.entries.length} disabled={invalidJson}
              expanded={draft.expanded.includes(entry.id)} t={t}
              onExpanded={expanded => setDraft(current => ({ ...current, expanded: expanded ? [...new Set([...current.expanded, entry.id])] : current.expanded.filter(id => id !== entry.id) }))}
              onEdit={value => setDraft(current => editStep(current, entry.id, value))}
              onType={kind => structuralChange(draft.entries.map(e => e.id === entry.id ? { ...e, value: defaultStep(kind) } : e), entry.id)}
              onMove={direction => { const entries = [...draft.entries]; const target = index + direction; const other = entries[target]; if (!other) return;
                entries[index] = other; entries[target] = entry; structuralChange(entries, entry.id); }}
              onRemove={() => { if (draft.entries.length <= 1) return; const entries = draft.entries.filter(e => e.id !== entry.id);
                structuralChange(entries, entries[Math.min(index, entries.length - 1)]?.id ?? null); }}/>)}
          </div>
          <Disclosure title={t("workflowJsonLabel")} variant="inline" isExpanded={options.jsonOpen} onExpandedChange={jsonOpen => setOptions(p => ({ ...p, jsonOpen }))}>
            <div className="developer-json-editor"><CodeEditor identity={"workflow:" + ctx.draftScope} language="json" value={draft.json} onChange={updateJson}
              active={active && options.jsonOpen} label={t("workflowJsonLabel")} testId="workflow-json"/></div>
          </Disclosure>
          <PermissionDetails><p className="developer-detail">{t("workflowHint")}</p></PermissionDetails>
        </div>
        <footer className="developer-footer"><p className="developer-caption">{t("workflowHint")}</p>
          <div className="developer-inline">{runId && <Button variant="ghost" onPress={() => intents.openRun(runId)}>{t("output")}</Button>}
            <Button variant="primary" busy={operation.locked} isDisabled={!ctx.running || validation !== null || !draft.label.trim()} onPress={start} data-testid="workflow-run">{t("runWorkflow")}</Button></div></footer>
      </div>
    </div>
  </section>;
}
function WorkflowStep({ entry, index, count, expanded, disabled, t, onExpanded, onEdit, onType, onMove, onRemove }: {
  entry: StepEntry; index: number; count: number; expanded: boolean; disabled: boolean; t: Translator;
  onExpanded(expanded: boolean): void; onEdit(value: DesktopWorkflowStep): void; onType(kind: DesktopWorkflowStep["kind"]): void;
  onMove(direction: -1 | 1): void; onRemove(): void;
}) {
  const step = entry.value;
  const summary = step.kind === "validation" ? step.task : step.kind === "terminal" ? step.command : step.code.split("\n")[0] ?? "";
  return <div className="developer-workflow-step" data-step-id={entry.id}>
    <div className="developer-step-actions">
      <IconButton icon="arrow-up" label={t("moveUp")} isDisabled={disabled || index === 0} onPress={() => onMove(-1)}/>
      <span className="developer-rotate-icon"><IconButton icon="arrow-up" label={t("moveDown")} isDisabled={disabled || index === count - 1} onPress={() => onMove(1)}/></span>
      <IconButton icon="dismiss" label={t("removeStep")} isDisabled={disabled || count <= 1} onPress={onRemove}/>
    </div>
    <Disclosure title={String(index + 1) + ". " + t(step.kind)} description={summary || t("workflowStep", { step: index + 1 })} isExpanded={expanded} onExpandedChange={onExpanded}>
      <div className="developer-step-fields">
        <Select label={t("stepKind")} value={step.kind} options={(["validation", "terminal", "python"] as const).map(kind => ({ value: kind, label: t(kind) }))} onChange={onType} isDisabled={disabled}/>
        {step.kind === "validation" ? <Select label={t("validationTask")} value={step.task} options={["typecheck", "test", "build"].map(value => ({ value, label: value }))}
          onChange={task => onEdit({ kind: "validation", task: task as "typecheck" | "test" | "build" })} isDisabled={disabled}/>
          : step.kind === "terminal" ? <TextArea label={t("command")} value={step.command} onChange={command => onEdit({ kind: "terminal", command })} rows={2} mono isDisabled={disabled}/>
            : <TextArea label={t("code")} value={step.code} onChange={code => onEdit({ kind: "python", code })} rows={4} mono isDisabled={disabled}/>}
      </div>
    </Disclosure>
  </div>;
}
