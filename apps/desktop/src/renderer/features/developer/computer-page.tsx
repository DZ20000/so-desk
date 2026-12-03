import { useRef } from "react";
import type { DesktopComputerObservation } from "../../../shared.js";
import { invokeTool } from "../../platform/bridge.js";
import { formatDateTime } from "../../i18n/index.js";
import { useFeatureState } from "../../state/feature-state.js";
import { Button, Disclosure, EmptyState, IconButton, InfoBar, Pane, PaneHeader, Switch, TextArea, TextField } from "../../ui/index.js";
import { ActionFailure, PermissionDetails, ReadFailure, RuntimeNotice, ToolToolbar, explainError,
  useDeveloperContext, useDeveloperOperation, useExternalRefresh, useToolQuery } from "./common.js";
import { coordinateTarget, previewTarget, type ComputerTarget } from "./models.js";
import { useT } from "./messages.js";

interface ComputerCapabilities { readonly available?: boolean; readonly operations?: readonly string[] }
export function ComputerPage({ active }: { active: boolean }) {
  const t = useT(); const ctx = useDeveloperContext(active);
  const caps = useToolQuery<ComputerCapabilities>("computer.capabilities", active && ctx.running, ctx.scope);
  const [draft, setDraft] = useFeatureState("developer:computer:draft:" + ctx.draftScope, { screenshot: true, text: "", key: "", path: "", x: "", y: "" });
  const [observed, setObserved] = useFeatureState<{ observation: DesktopComputerObservation | null; stale: boolean }>("developer:computer:observation:" + ctx.scope, { observation: null, stale: false });
  const [target, setTarget] = useFeatureState<ComputerTarget | null>("developer:computer:target:" + ctx.scope, null);
  const [windowId, setWindowId] = useFeatureState<string | null>("developer:computer:window:" + ctx.scope, null);
  const operation = useDeveloperOperation(ctx.scope, "computer");
  const image = useRef<HTMLImageElement>(null);
  const observation = observed.observation;
  const available = ctx.running && caps.data?.available === true && !operation.locked;
  const enabled = available && observation !== null && !observed.stale;
  const selectedWindow = observation?.windows.find(w => w.id === windowId);
  useExternalRefresh(ctx.scope, "computer.", () => setObserved(current => ({ ...current, stale: true })));
  const accept = (next: DesktopComputerObservation) => {
    setObserved({ observation: next, stale: false }); setTarget(null);
    setWindowId(current => next.windows.some(w => w.id === current) ? current : null);
  };
  const observe = () => void operation.perform(() => invokeTool<DesktopComputerObservation>("computer.observe", { includeScreenshot: draft.screenshot }), accept);
  const act = (action: Readonly<Record<string, unknown>>) => {
    if (!enabled || !observation) return;
    void operation.perform(async () => {
      try { return await invokeTool<DesktopComputerObservation>("computer.action", { expectedRevision: observation.revision, action }); }
      catch (error) { setObserved(current => ({ ...current, stale: true })); throw error; }
    }, accept);
  };
  const selectCoordinates = () => {
    if (!observation) return;
    try {
      if (!draft.x.trim() || !draft.y.trim()) throw new Error(t("coordinateInvalid"));
      setTarget(coordinateTarget(observation.virtualScreen, Number(draft.x), Number(draft.y))); operation.setError(null);
    } catch (error) { operation.setError(explainError(error, t)); }
  };
  const supports = (operationName: string) => caps.data?.operations === undefined || caps.data.operations.includes(operationName);
  return <section className="developer-page" data-layout="fill" data-testid="developer-computer">
    <ToolToolbar available={caps.data?.available} label={caps.isPending ? t("loading") : caps.data?.available ? t("computerAvailable") : t("computerUnavailable")}
      actions={<div className="developer-inline developer-wrap">
        <Switch label={t("includeScreenshot")} isSelected={draft.screenshot} onChange={screenshot => setDraft(p => ({ ...p, screenshot }))}/>
        <IconButton icon="sync" label={t("refresh")} isDisabled={!ctx.running || caps.isFetching} onPress={() => void caps.refetch()}/>
        <Button variant="primary" busy={operation.locked} isDisabled={!available} onPress={observe} data-testid="computer-observe">{t(observation ? "captureAgain" : "capture")}</Button>
      </div>}/>
    <RuntimeNotice running={ctx.running}/><ReadFailure error={caps.error} retry={() => void caps.refetch()}/><ActionFailure error={operation.error}/>
    {observed.stale && <InfoBar tone="warning">{t("stale")}</InfoBar>}
    <div className="developer-workbench developer-computer-grid">
      <div className="developer-computer-observation">
        <PaneHeader title={observation ? observation.virtualScreen.width + "×" + observation.virtualScreen.height : t("computerEmpty")}
          meta={observation ? t("windows") + " · " + observation.windows.length : undefined}/>
        <div className="developer-desktop-preview" data-testid="scroll-region" data-region="computer-preview">
          {observation?.screenshotBase64 ? <button type="button" className="developer-target-image" aria-label={t("computerPreview")} onClick={event => {
            const bounds = image.current?.getBoundingClientRect();
            if (!bounds || !bounds.width || !bounds.height) return;
            const next = previewTarget(observation.virtualScreen, event.detail === 0 ? 0.5 : (event.clientX - bounds.left) / bounds.width,
              event.detail === 0 ? 0.5 : (event.clientY - bounds.top) / bounds.height);
            setTarget(next); setDraft(p => ({ ...p, x: String(next.x), y: String(next.y) }));
          }}><img ref={image} className="developer-desktop-image" src={"data:image/jpeg;base64," + observation.screenshotBase64} alt={t("computerPreview")}/>
            {target && <span aria-hidden className="developer-target-marker" style={{ left: target.relativeX * 100 + "%", top: target.relativeY * 100 + "%" }}/>}
          </button> : <EmptyState icon="desktop" title={observation ? t("noScreenshot") : t("computerEmpty")} description={t("computerHint")}/>}
        </div>
        <PaneHeader title={t("windows")} meta={observation ? formatDateTime(observation.capturedAt, "time") : undefined}/>
        <div className="developer-window-list" data-testid="scroll-region" data-region="computer-windows">
          {observation?.windows.length ? observation.windows.map(w => <button key={w.id} type="button" className="sv-row developer-session-row"
            aria-pressed={w.id === windowId} data-window-id={w.id} onClick={() => setWindowId(w.id)} title={w.title}>
            <span className="developer-row-copy"><strong>{w.title || w.id}</strong><small>PID {w.processId} · {w.bounds.width}×{w.bounds.height}</small></span>
            <code>{w.id}</code></button>) : <EmptyState title={t("noWindows")}/>}
        </div>
      </div>
      <Pane title={t("actions")}>
        <div className="developer-config">
          <div className="developer-target-label"><span className="developer-caption">{t("target")}</span><strong>{target ? target.x + ", " + target.y : t("noTarget")}</strong>
            {selectedWindow && <span title={selectedWindow.title} className="developer-ellipsis">{selectedWindow.title}</span>}</div>
          <Button variant="secondary" isDisabled={!enabled || !target || !supports("click")} onPress={() => { if (target) act({ operation: "click", x: target.x, y: target.y }); }}>{t("clickTarget")}</Button>
          <Button variant="ghost" isDisabled={!enabled || !selectedWindow || !supports("focus_window")} onPress={() => { if (selectedWindow) act({ operation: "focus_window", windowId: selectedWindow.id }); }}>{t("focusWindow")}</Button>
          <TextArea label={t("inputText")} value={draft.text} onChange={text => setDraft(p => ({ ...p, text }))} rows={3}/>
          <Button variant="secondary" isDisabled={!enabled || !draft.text || !supports("type_text")} onPress={() => act({ operation: "type_text", text: draft.text })}>{t("type")}</Button>
          <TextField label={t("key")} value={draft.key} onChange={key => setDraft(p => ({ ...p, key }))} mono/>
          <Button variant="secondary" isDisabled={!enabled || !draft.key.trim() || !supports("press_key")} onPress={() => act({ operation: "press_key", key: draft.key.trim() })}>{t("pressKey")}</Button>
          <Disclosure title={t("coordinates")} variant="inline">
            <div className="developer-fields"><TextField label="X" value={draft.x} type="number" onChange={x => setDraft(p => ({ ...p, x }))}/>
              <TextField label="Y" value={draft.y} type="number" onChange={y => setDraft(p => ({ ...p, y }))}/></div>
            <Button variant="secondary" isDisabled={!observation} onPress={selectCoordinates}>{t("selectCoordinates")}</Button>
          </Disclosure>
          <Disclosure title={t("launch")} variant="inline"><TextField label={t("executable")} value={draft.path} onChange={path => setDraft(p => ({ ...p, path }))} mono/>
            <Button variant="secondary" isDisabled={!enabled || !draft.path.trim() || !supports("launch_application")} onPress={() => act({ operation: "launch_application", path: draft.path.trim() })}>{t("launch")}</Button></Disclosure>
          <PermissionDetails><dl className="developer-facts"><dt>{t("revision")}</dt><dd className="developer-mono">{observation?.revision ?? "—"}</dd></dl></PermissionDetails>
        </div>
      </Pane>
    </div>
  </section>;
}
