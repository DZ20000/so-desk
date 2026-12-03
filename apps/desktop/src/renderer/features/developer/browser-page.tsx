import type { DesktopBrowserElement, DesktopBrowserObservation, DesktopBrowserSession } from "../../../shared.js";
import { invokeTool } from "../../platform/bridge.js";
import { useFeatureState } from "../../state/feature-state.js";
import { Button, Checkbox, Disclosure, EmptyState, IconButton, InfoBar, Pane, PaneHeader, Switch, Tabs, TabList, Tab, TabPanel, TextArea, TextField, StatusGlyph } from "../../ui/index.js";
import { ActionFailure, CopyButton, PermissionDetails, ReadFailure, RuntimeNotice, TextOutput, ToolToolbar,
  useDeveloperContext, useDeveloperOperation, useExternalRefresh, useToolQuery } from "./common.js";
import { canTypeElement, navigationUrl, parseDomains, serializeResult } from "./models.js";
import { useT } from "./messages.js";

interface BrowserCapabilities { readonly available?: boolean }
interface ObservationEntry { readonly observation: DesktopBrowserObservation; readonly stale: boolean }
interface BrowserDraft { url: string; text: string; replace: boolean; submit: boolean; expression: string; screenshot: boolean; tab: string }
export function BrowserPage({ active }: { active: boolean }) {
  const t = useT(); const ctx = useDeveloperContext(active);
  const caps = useToolQuery<BrowserCapabilities>("browser.capabilities", active && ctx.running, ctx.scope);
  const sessions = useToolQuery<readonly DesktopBrowserSession[]>("browser.session.list", active && ctx.running, ctx.scope);
  const [domains, setDomains] = useFeatureState("developer:browser:domains:" + ctx.draftScope, "");
  const [selected, setSelected] = useFeatureState<string | null>("developer:browser:selected:" + ctx.scope, null);
  const sessionId = selected ?? sessions.data?.find(s => s.state === "ready")?.id ?? sessions.data?.[0]?.id ?? null;
  const session = sessions.data?.find(s => s.id === sessionId);
  const [records, setRecords] = useFeatureState<Readonly<Record<string, ObservationEntry>>>("developer:browser:observations:" + ctx.scope, {});
  const [draft, setDraft] = useFeatureState<BrowserDraft>("developer:browser:draft:" + ctx.draftScope + ":" + sessionId,
    () => ({ url: session?.url === "about:blank" ? "" : session?.url ?? "", text: "", replace: true, submit: false, expression: "", screenshot: false, tab: "text" }));
  const [ref, setRef] = useFeatureState<string | null>("developer:browser:ref:" + ctx.scope + ":" + sessionId, null);
  const [evaluation, setEvaluation] = useFeatureState("developer:browser:evaluation:" + ctx.scope + ":" + sessionId, "");
  const operation = useDeveloperOperation(ctx.scope, "browser");
  const entry = sessionId ? records[sessionId] : undefined;
  const observation = entry?.observation;
  const stale = entry?.stale === true || (observation !== undefined && session !== undefined &&
    (session.url !== observation.url || session.title !== observation.title || session.blockedRequestCount !== observation.blockedRequestCount));
  const element = observation?.elements.find(e => e.ref === ref);
  const enabled = ctx.running && caps.data?.available === true && session?.state === "ready" && !operation.locked;
  const validObservation = enabled && observation !== undefined && !stale;
  useExternalRefresh(ctx.scope, "browser.", () => setRecords(current => Object.fromEntries(Object.entries(current).map(([id, record]) => [id, { ...record, stale: true }]))));
  const refresh = () => { void caps.refetch(); void sessions.refetch(); };
  const markStale = (id = sessionId) => {
    if (id) setRecords(current => current[id] ? { ...current, [id]: { ...current[id], stale: true } } : current);
  };
  const request = async <T,>(action: () => Promise<T>): Promise<T> => {
    try { return await action(); }
    catch (error) { markStale(); throw error; }
  };
  const accept = (next: DesktopBrowserObservation) => {
    setRecords(current => ({ ...current, [next.id]: { observation: next, stale: false } }));
    setRef(current => next.elements.some(e => e.ref === current) ? current : null);
    void sessions.refetch();
  };
  const observe = () => { if (sessionId) void operation.perform(() => request(() => invokeTool<DesktopBrowserObservation>("browser.observe", { sessionId, includeScreenshot: draft.screenshot })), accept); };
  const navigate = () => { if (sessionId) void operation.perform(() => { const url = navigationUrl(draft.url); return request(() => invokeTool<DesktopBrowserObservation>("browser.navigate", { sessionId, url })); }, accept); };
  const click = () => { if (validObservation && observation && element && !element.disabled) void operation.perform(() => request(() => invokeTool<DesktopBrowserObservation>("browser.click",
    { sessionId: observation.id, expectedRevision: observation.revision, ref: element.ref })), accept); };
  const type = () => {
    if (!validObservation || !observation || !canTypeElement(element)) return;
    const text = draft.text;
    void operation.perform(() => request(() => invokeTool<DesktopBrowserObservation>("browser.type",
      { sessionId: observation.id, expectedRevision: observation.revision, ref: element!.ref, text, replace: draft.replace, submit: draft.submit })),
      result => { accept(result); setDraft(current => current.text === text ? { ...current, text: "" } : current); });
  };
  return <section className="developer-page" data-layout="fill" data-testid="developer-browser">
    <ToolToolbar available={caps.data?.available} label={caps.isPending ? t("loading") : caps.data?.available ? t("browserAvailable") : t("browserUnavailable")}
      actions={<div className="developer-inline"><IconButton icon="sync" label={t("refresh")} isDisabled={!ctx.running || caps.isFetching} onPress={refresh}/>
        <Button variant="secondary" busy={operation.locked} isDisabled={!ctx.running || caps.data?.available !== true || !domains.trim()} data-testid="browser-session-create"
          onPress={() => void operation.perform(() => invokeTool<DesktopBrowserSession>("browser.session.create", { allowedDomains: parseDomains(domains) }),
            result => { setSelected(result.id); void sessions.refetch(); })}>{t("createBrowser")}</Button></div>}/>
    <RuntimeNotice running={ctx.running}/><ReadFailure error={caps.error ?? sessions.error} retry={refresh}/><ActionFailure error={operation.error}/>
    <TextField label={t("domains")} value={domains} onChange={setDomains} description={t("domainsHint")} mono/>
    <div className="developer-workbench developer-browser-grid">
      <Pane title={t("sessions")} meta={String(sessions.data?.length ?? 0)}>
        <div className="developer-session-list" data-testid="scroll-region" data-region="browser-sessions">
          {sessions.data?.map(item => <button type="button" className="sv-row developer-session-row" key={item.id} aria-pressed={sessionId === item.id}
            data-session-id={item.id} onClick={() => setSelected(item.id)} title={item.url}>
            <StatusGlyph kind={item.state === "ready" ? "live" : item.state === "failed" ? "failed" : "neutral"}/>
            <span className="developer-row-copy"><strong>{item.title || item.url || item.id.slice(0, 8)}</strong>
              <small>{t(item.state)} · {item.allowedDomains.join(", ")}</small></span></button>)}
        </div>
      </Pane>
      {session ? <div className="developer-browser-main">
        <div className="developer-browser-address" onKeyDown={event => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing && enabled) { event.preventDefault(); navigate(); }
        }}>
          <TextField label={t("url")} type="url" value={draft.url} onChange={url => setDraft(p => ({ ...p, url }))} isDisabled={!enabled} data-testid="browser-url"/>
          <Button variant="primary" isDisabled={!enabled || !draft.url.trim()} onPress={navigate} data-testid="browser-navigate">{t("navigate")}</Button>
          <Button variant="secondary" isDisabled={!enabled} onPress={observe} data-testid="browser-observe">{t("observe")}</Button>
        </div>
        <div className="developer-inline developer-spread developer-inset-row">
          <Switch label={t("includeScreenshot")} isSelected={draft.screenshot} onChange={screenshot => setDraft(p => ({ ...p, screenshot }))}/>
          <span className="developer-caption">{t("blocked", { count: session.blockedRequestCount })}</span>
          <Button variant="danger-ghost" size="sm" isDisabled={!ctx.running || operation.locked || session.state === "closed"} onPress={() =>
            void operation.perform(() => request(() => invokeTool<DesktopBrowserSession>("browser.session.close", { sessionId: session.id })),
              () => { markStale(session.id); void sessions.refetch(); })}>{t("closeBrowser")}</Button>
        </div>
        {stale && <InfoBar tone="warning" action={<Button variant="ghost" isDisabled={!enabled} onPress={observe}>{t("observe")}</Button>}>{t("stale")}</InfoBar>}
        <Tabs selectedKey={draft.tab} onSelectionChange={key => setDraft(p => ({ ...p, tab: String(key) }))} className="developer-browser-observation">
          <div className="developer-inline developer-spread"><TabList aria-label={t("observe")} size="compact"><Tab id="text">{t("pageText")}</Tab><Tab id="image">{t("screenshot")}</Tab></TabList>
            <span className="developer-revision" title={observation?.revision}>{observation?.revision}</span></div>
          <TabPanel id="text" className="developer-output-panel">{observation ? <TextOutput identity={"browser:" + ctx.scope + ":" + sessionId}
            label={t("pageText")} value={observation.text + (observation.accessibility.length ? "\n\n" + observation.accessibility.map(n => "[" + n.role + "] " + n.name).join("\n") : "")}/>
            : <EmptyState title={t("observationEmpty")}/>}</TabPanel>
          <TabPanel id="image" className="developer-image-panel">{observation?.screenshotBase64 ? <img className="developer-screenshot" alt={t("browserPreview")} src={"data:image/jpeg;base64," + observation.screenshotBase64}/>
            : <EmptyState title={t("noScreenshot")}/>}</TabPanel>
        </Tabs>
        <PaneHeader title={t("elements")} meta={observation ? String(observation.elements.length) : undefined}/>
        <div className="developer-browser-actions">
          <div className="developer-element-list" data-testid="scroll-region" data-region="browser-elements">
            {observation?.elements.length ? observation.elements.map(item => <ElementRow key={item.ref} element={item} selected={item.ref === ref} onSelect={() => setRef(item.ref)}/>)
              : <EmptyState title={t("noElements")}/>}
          </div>
          <div className="developer-browser-inputs">
            {element?.sensitive && <InfoBar tone="warning">{t("humanHandoff")}</InfoBar>}
            <TextArea label={t("inputText")} rows={2} value={draft.text} onChange={text => setDraft(p => ({ ...p, text }))} isDisabled={!validObservation || !canTypeElement(element)}/>
            <div className="developer-inline developer-wrap">
              <Checkbox label={t("replaceText")} isSelected={draft.replace} onChange={replace => setDraft(p => ({ ...p, replace }))}/>
              <Checkbox label={t("submitText")} isSelected={draft.submit} onChange={submit => setDraft(p => ({ ...p, submit }))}/>
              <Button variant="secondary" onPress={type} isDisabled={!validObservation || !canTypeElement(element) || !draft.text}>{t("type")}</Button>
            </div>
            <div className="developer-inline developer-wrap"><Button variant="secondary" isDisabled={!validObservation || !element || element.disabled} onPress={click}>{t("clickElement")}</Button>
              {!element && <span className="developer-caption">{t("selectElement")}</span>}</div>
            <Disclosure title={t("evaluate")} variant="inline">
              <TextArea label={t("expression")} value={draft.expression} onChange={expression => setDraft(p => ({ ...p, expression }))} rows={3} mono description={t("evaluateHint")}/>
              <Button variant="secondary" isDisabled={!enabled || !draft.expression.trim()} onPress={() => void operation.perform(() => request(() => invokeTool<{ readonly result: unknown }>("browser.evaluate",
                { sessionId, expression: draft.expression })), result => {
                  setEvaluation(serializeResult(result.result));
                  markStale();
                })}>{t("evaluate")}</Button>
              {evaluation && <><TextOutput identity={"browser:evaluation:" + ctx.scope + ":" + sessionId} label={t("output")} value={evaluation}/><CopyButton text={evaluation}/></>}
            </Disclosure><PermissionDetails/>
          </div>
        </div>
      </div> : <EmptyState icon="globe" title={t("browserEmpty")} description={t("browserHint")}/>}
    </div>
  </section>;
}
function ElementRow({ element, selected, onSelect }: { element: DesktopBrowserElement; selected: boolean; onSelect(): void }) {
  const t = useT();
  return <button type="button" className="sv-row developer-element-row" aria-pressed={selected} onClick={onSelect} data-element-ref={element.ref}
    title={element.name || element.text || element.tag}><StatusGlyph kind={element.sensitive ? "warning" : "neutral"}/>
    <span className="developer-row-copy"><strong>{element.name || element.text || element.tag}</strong>
      <small>{element.role} · {element.ref}{element.sensitive ? " · " + t("humanHandoff") : ""}</small></span></button>;
}
