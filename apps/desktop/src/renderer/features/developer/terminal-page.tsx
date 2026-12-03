import { useEffect } from "react";
import type { DesktopTerminalSession } from "../../../shared.js";
import type { Route } from "../../state/router.js";
import { invokeTool } from "../../platform/bridge.js";
import { useFeatureState } from "../../state/feature-state.js";
import { queryClient, queryKeys } from "../../state/query.js";
import { Button, Checkbox, Disclosure, EmptyState, IconButton, Pane, PaneHeader, TextArea, TextField, StatusGlyph } from "../../ui/index.js";
import { useLocale } from "../../i18n/index.js";
import { formatTerminalOutput } from "../../terminal-output.js";
import { ActionFailure, PermissionDetails, ReadFailure, RuntimeNotice, TextOutput, ToolToolbar,
  useDeveloperContext, useDeveloperOperation, useExternalRefresh, useToolQuery } from "./common.js";
import { terminalSize } from "./models.js";
import { useT } from "./messages.js";

export function TerminalPage({ route, active }: { route: Extract<Route, { id: "terminal" }>; active: boolean }) {
  const t = useT(); const locale = useLocale();
  const ctx = useDeveloperContext(active);
  const [options, setOptions] = useFeatureState("developer:terminal:options:" + ctx.draftScope, { cwd: "", columns: "120", rows: "32", appendEnter: true });
  const [selected, setSelected] = useFeatureState<string | null>("developer:terminal:selected:" + ctx.scope, null);
  const sessions = useToolQuery<readonly DesktopTerminalSession[]>("terminal.session.list", active && ctx.running, ctx.scope);
  const selectedId = selected ?? route.sessionId ?? sessions.data?.[0]?.id ?? null;
  const detail = useToolQuery<DesktopTerminalSession>("terminal.session.read", active && ctx.running && selectedId !== null,
    ctx.scope, { sessionId: selectedId }, [selectedId ?? "none"]);
  const [draft, setDraft] = useFeatureState("developer:terminal:input:" + ctx.draftScope + ":" + selectedId, "");
  const operation = useDeveloperOperation(ctx.scope, "terminal");
  useExternalRefresh(ctx.scope, "terminal.");
  useEffect(() => { if (route.sessionId) setSelected(route.sessionId); }, [route.sessionId, ctx.scope, setSelected]);
  const session = detail.data?.id === selectedId ? detail.data : sessions.data?.find(s => s.id === selectedId);
  const live = session?.state === "starting" || session?.state === "running";
  const refresh = () => { void sessions.refetch(); if (selectedId) void detail.refetch(); };
  const accept = (result: DesktopTerminalSession) => {
    queryClient.setQueryData(queryKeys.feature(ctx.scope, "terminal.session.read", result.id), result);
    void sessions.refetch();
  };
  const create = () => void operation.perform(() => invokeTool<DesktopTerminalSession>("terminal.session.create",
    { cwd: options.cwd.trim(), ...terminalSize(options.columns, options.rows) }), result => { setSelected(result.id); accept(result); });
  const send = () => {
    if (!selectedId || !draft || !live) return;
    const source = draft;
    void operation.perform(() => invokeTool<DesktopTerminalSession>("terminal.session.write",
      { sessionId: selectedId, data: source, appendEnter: options.appendEnter }), result => {
      setDraft(current => current === source ? "" : current); accept(result);
    });
  };
  return <section className="developer-page" data-layout="fill" data-testid="developer-terminal">
    <ToolToolbar available={!ctx.running || sessions.isError ? false : sessions.isPending ? undefined : true} label={!ctx.running || sessions.isError ? t("unavailable") : sessions.isPending ? t("loading") : t("terminalAvailable")} actions={<div className="developer-inline">
      <IconButton icon="sync" label={t("refresh")} isDisabled={!ctx.running || sessions.isFetching} onPress={refresh}/>
      <Button variant="primary" onPress={create} busy={operation.locked} isDisabled={!ctx.running} data-testid="terminal-create">{t("createTerminal")}</Button>
    </div>}/>
    <RuntimeNotice running={ctx.running}/><ReadFailure error={sessions.error ?? detail.error} retry={refresh}/><ActionFailure error={operation.error}/>
    <Disclosure title={t("terminalOptions")} variant="inline"><div className="developer-fields developer-terminal-options">
      <TextField label={t("cwd")} value={options.cwd} onChange={cwd => setOptions(p => ({ ...p, cwd }))} description={t("relativePath")} mono/>
      <TextField label={t("columns")} value={options.columns} type="number" onChange={columns => setOptions(p => ({ ...p, columns }))}/>
      <TextField label={t("rows")} value={options.rows} type="number" onChange={rows => setOptions(p => ({ ...p, rows }))}/>
    </div><PermissionDetails/></Disclosure>
    <div className="developer-workbench developer-terminal-grid">
      <Pane title={t("sessions")} meta={String(sessions.data?.length ?? 0)}>
        <div className="developer-session-list" data-testid="scroll-region" data-region="terminal-sessions">
          {sessions.data?.map(item => <button type="button" key={item.id} className="sv-row developer-session-row" aria-pressed={selectedId === item.id}
            data-session-id={item.id} onClick={() => setSelected(item.id)} title={item.relativeCwd || t("root")}>
            <StatusGlyph kind={item.state === "running" ? "live" : item.state === "failed" ? "failed" : "neutral"}/>
            <span className="developer-row-copy"><strong>{item.relativeCwd || t("root")}</strong><small>{item.columns}×{item.rows} · {t(item.state)}</small></span>
          </button>)}
        </div>
      </Pane>
      <div className="developer-console">
        <PaneHeader title={session?.relativeCwd || t("terminal")} meta={session ? t(session.state) : undefined} actions={<div className="developer-inline">
          <Button variant="ghost" size="sm" isDisabled={!live || operation.locked || !ctx.running} onPress={() => {
            if (selectedId) void operation.perform(() => invokeTool<DesktopTerminalSession>("terminal.session.resize", { sessionId: selectedId, ...terminalSize(options.columns, options.rows) }), accept);
          }}>{t("resize")}</Button>
          <Button variant="danger-ghost" size="sm" isDisabled={!live || operation.locked || !ctx.running} onPress={() => {
            if (selectedId) void operation.perform(() => invokeTool<DesktopTerminalSession>("terminal.session.close", { sessionId: selectedId }), accept);
          }}>{t("closeTerminal")}</Button>
        </div>}/>
        {session ? <TextOutput identity={"terminal:" + ctx.scope + ":" + session.id} label={t("output")} value={formatTerminalOutput(session, locale)}/>
          : <EmptyState icon="terminal" title={t("terminalEmpty")} description={sessions.isPending && ctx.running ? t("loading") : t("terminalHint")}/>}
        <div className="developer-terminal-composer" onKeyDown={event => { if (event.ctrlKey && event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); send(); } }}>
          <TextArea label={t("terminalInput")} labelHidden value={draft} onChange={setDraft} rows={2} mono isDisabled={!live || !ctx.running || operation.locked}
            data-testid="terminal-input"/>
          <div className="developer-inline developer-spread"><Checkbox label={t("appendEnter")} isSelected={options.appendEnter} onChange={appendEnter => setOptions(p => ({ ...p, appendEnter }))}/>
            <Button variant="primary" busy={operation.locked} isDisabled={!live || !draft || !ctx.running} onPress={send} data-testid="terminal-send">{t("send")}</Button></div>
          <p className="developer-caption">{live ? t("terminalShortcut") : t("terminalClosed")}</p>
        </div>
      </div>
    </div>
  </section>;
}
