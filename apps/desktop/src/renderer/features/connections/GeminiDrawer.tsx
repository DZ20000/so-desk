import { useRef, useState, type ReactElement } from "react";
import type { DesktopGeminiConnectionStatus } from "../../../shared.js";
import { desktopApi } from "../../platform/bridge.js";
import { useActionLock } from "../../state/feature-state.js";
import { readRuntimeEpoch, useRuntimeState } from "../../state/runtime-state.js";
import { Button, Disclosure, Drawer, InfoBar, SettingGroup, SettingRow, Skeleton, StatusGlyph, TextField } from "../../ui/index.js";
import { LOCKS, acceptGeminiStatus, refreshGemini, useGeminiStatus } from "./actions.js";
import { ProtectedEditor, ConfigurationReview } from "./GeminiEditors.js";
import { useDrawerT } from "./drawer-messages.js";
import { useConnectionsT } from "./messages.js";
import { geminiTone, toneGlyph } from "./model.js";
import { geminiInput, keepProtected, publicDraft, savedGeminiMatches, type GeminiPublicDraft, type ProtectedDraft } from "./gemini-model.js";

function GeminiForm({ status, readFailed, onClose }: { status: DesktopGeminiConnectionStatus; readFailed: boolean; onClose(): void }): ReactElement {
  const t = useDrawerT(); const tc = useConnectionsT(); const state = useRuntimeState(); const lock = useActionLock(LOCKS.gemini);
  const [baseline, setBaseline] = useState(() => publicDraft(status.configuration));
  const [draft, setDraft] = useState<GeminiPublicDraft>(() => publicDraft(status.configuration));
  const [protectedValues, setProtectedValues] = useState<ProtectedDraft>(keepProtected);
  const [editor, setEditor] = useState<"protected" | "import" | "preset" | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "error" | "success" | "warning"; text: string } | null>(null);
  const dirty = JSON.stringify(baseline) !== JSON.stringify(draft) ||
    Object.values(protectedValues).some(value => value.action !== "keep");
  const change = (patch: Partial<GeminiPublicDraft>) => { setDraft(current => ({ ...current, ...patch })); setFeedback(null); };
  const save = () => lock.run(async () => {
    setFeedback(null);
    let input;
    try { input = geminiInput(draft, protectedValues); }
    catch { setFeedback({ tone: "error", text: t("connections.geminiDrawer.invalid") }); return; }
    const epoch = readRuntimeEpoch();
    try {
      // Saving never invokes startGeminiConnection. An already enabled listener may be rebuilt by the host.
      const next = await desktopApi().configureGeminiConnection(input);
      const current = await acceptGeminiStatus(next, epoch);
      if (!current || !savedGeminiMatches(input, next)) { setFeedback({ tone: "error", text: t("connections.geminiDrawer.saveUnconfirmed") }); return; }
      const saved = publicDraft(next.configuration); setBaseline(saved); setDraft(saved); setProtectedValues(keepProtected());
      setFeedback({ tone: next.phase === "error" ? "warning" : "success", text: next.phase === "listening"
        ? t("connections.geminiDrawer.savedActive") : t("connections.geminiDrawer.saved") });
    } catch { setFeedback({ tone: "error", text: t("connections.geminiDrawer.saveUnconfirmed") }); }
  });
  const protectedLabel = (field: "ownerSubject" | "introspectionAuthorization"): string => {
    const value = protectedValues[field];
    if (value.action === "forget") return t("connections.geminiDrawer.willForget");
    if (value.action === "replace") return t("connections.geminiDrawer.willReplace");
    const present = field === "ownerSubject" ? status.hasOwnerSubject : status.hasIntrospectionAuthorization;
    return t(present ? "connections.geminiDrawer.savedHidden" : "connections.geminiDrawer.notSaved");
  };
  return <Drawer title={t("connections.geminiDrawer.title")} isOpen className="connections-drawer"
    isDismissable={!lock.locked} onOpenChange={open => { if (!open && !lock.locked) onClose(); }} data-testid="gemini-drawer" closeButtonTestId="gemini-close"
    footer={<><span className="connections-draft-state" data-testid="gemini-dirty" data-dirty={dirty}>{dirty ? t("connections.geminiDrawer.unsaved") : ""}</span>
      <Button variant="ghost" data-testid="gemini-cancel" isDisabled={lock.locked} onPress={onClose}>{t("connections.geminiDrawer.cancel")}</Button>
      <Button variant="primary" data-testid="gemini-save" busy={lock.locked} isDisabled={!dirty || editor !== null}
        onPress={() => { void save(); }}>{t("connections.geminiDrawer.save")}</Button></>}>
    <div className="connections-drawer-toolbar">
      <Button size="sm" isDisabled={lock.locked} data-testid="gemini-import-open" onPress={() => setEditor("import")}>{t("connections.geminiDrawer.import")}</Button>
      <Button size="sm" isDisabled={lock.locked} data-testid="gemini-preset-open" onPress={() => setEditor("preset")}>{t("connections.geminiDrawer.preset")}</Button>
    </div>
    {readFailed && <InfoBar tone="warning">{t("connections.geminiDrawer.readFailed")}</InfoBar>}
    {feedback && <div role="status" data-testid="gemini-save-feedback"><InfoBar tone={feedback.tone}>{feedback.text}</InfoBar></div>}
    <div className="connections-form-fields">
      <TextField label={t("connections.geminiDrawer.publicUrl")} type="url" value={draft.publicMcpUrl} onChange={value => change({ publicMcpUrl: value })}
        isDisabled={lock.locked} data-testid="gemini-public-url" autoComplete="off" />
      <TextField label={t("connections.geminiDrawer.discoveryUrl")} type="url" value={draft.oauthDiscoveryUrl} onChange={value => change({ oauthDiscoveryUrl: value })}
        isDisabled={lock.locked} data-testid="gemini-discovery-url" autoComplete="off" />
      <TextField label={t("connections.geminiDrawer.introspectionUrl")} type="url" value={draft.introspectionUrl} onChange={value => change({ introspectionUrl: value })}
        isDisabled={lock.locked} data-testid="gemini-introspection-url" autoComplete="off" />
      <div className="connections-field-pair">
        <TextField label={t("connections.geminiDrawer.clientId")} value={draft.clientId} onChange={value => change({ clientId: value })}
          isDisabled={lock.locked} data-testid="gemini-client-id" autoComplete="off" />
        <TextField label={t("connections.geminiDrawer.port")} type="number" min={0} max={65535} step={1} value={draft.loopbackPort}
          onChange={value => change({ loopbackPort: value })} isDisabled={lock.locked} data-testid="gemini-port" />
      </div>
    </div>
    <SettingGroup title={t("connections.geminiDrawer.protected")}>
      <div data-has-owner-subject={status.hasOwnerSubject} data-has-introspection-authorization={status.hasIntrospectionAuthorization} data-testid="gemini-protected-presence">
        <SettingRow title={t("connections.geminiDrawer.owner")} description={protectedLabel("ownerSubject")} />
        <SettingRow title={t("connections.geminiDrawer.authorization")} description={protectedLabel("introspectionAuthorization")} />
      </div>
      <Button size="sm" data-testid="gemini-protected-open" isDisabled={lock.locked} onPress={() => setEditor("protected")}>{t("connections.geminiDrawer.replaceOrClear")}</Button>
    </SettingGroup>
    <Disclosure title={t("connections.geminiDrawer.status")} triggerTestId="gemini-status-toggle">
      <div className="connections-drawer-status"><StatusGlyph kind={toneGlyph(geminiTone(status, state?.phase === "running"))} />
        <span>{tc(`connections.gemini.${status.phase}`)}</span></div>
      {status.listenEndpoint && <SettingRow title={t("connections.geminiDrawer.listener")} control={<code className="connections-value">{status.listenEndpoint}</code>} />}
      <p className="connections-muted">{t(status.phase === "listening" ? "connections.geminiDrawer.listenNote" : "connections.geminiDrawer.setupNote")}</p>
      {status.lastError !== null && <InfoBar tone="warning">{status.lastError}</InfoBar>}
      <Button size="sm" variant="ghost" icon="sync" isDisabled={lock.locked} onPress={() => { void lock.run(refreshGemini); }}>{tc("connections.action.refresh")}</Button>
    </Disclosure>
    {editor === "protected" && <ProtectedEditor initial={protectedValues} onCancel={() => setEditor(null)} onApply={value => {
      setProtectedValues(value); setFeedback(null); setEditor(null);
    }} />}
    {(editor === "import" || editor === "preset") && <ConfigurationReview kind={editor} onCancel={() => setEditor(null)}
      onApply={value => { setDraft(value); setFeedback(null); setEditor(null); }} />}
  </Drawer>;
}

export function GeminiDrawer({ onClose }: { onClose(): void }): ReactElement {
  const query = useGeminiStatus({ active: true }); const t = useDrawerT(); const tc = useConnectionsT();
  // Keep the same editing form alive while a new host lifecycle obtains its first status.
  const lastStatus = useRef(query.data);
  if (query.data !== undefined) lastStatus.current = query.data;
  const status = query.data ?? lastStatus.current;
  if (status !== undefined) return <GeminiForm status={status} readFailed={query.isError} onClose={onClose} />;
  return <Drawer title={t("connections.geminiDrawer.title")} isOpen onOpenChange={open => { if (!open) onClose(); }}
    className="connections-drawer" data-testid="gemini-drawer" closeButtonTestId="gemini-close" footer={<Button onPress={onClose}>{t("connections.geminiDrawer.cancel")}</Button>}>
    {query.isError ? <InfoBar tone="error" action={<Button onPress={() => { void query.refetch(); }}>{tc("connections.action.refresh")}</Button>}>
      {t("connections.geminiDrawer.readFailed")}</InfoBar> : <Skeleton lines={5} />}
  </Drawer>;
}
