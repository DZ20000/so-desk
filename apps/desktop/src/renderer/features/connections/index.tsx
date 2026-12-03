import { useEffect, useState, type ReactElement } from "react";
import { Button as AriaButton, Dialog as AriaDialog, DialogTrigger, Heading, Popover } from "react-aria-components";
import { intents, useConnectionPanel } from "../../state/router.js";
import { useRuntimeState } from "../../state/runtime-state.js";
import { Button, Icon, StatusGlyph } from "../../ui/index.js";
import { useGeminiStatus } from "./actions.js";
import { ChatGptDrawer } from "./ChatGptDrawer.js";
import { ConnectionRows } from "./ConnectionRows.js";
import { GeminiDrawer } from "./GeminiDrawer.js";
import { HostDrawer } from "./HostDrawer.js";
import { useConnectionsT } from "./messages.js";
import { bandSummary, geminiTone, runtimeTone, toneGlyph, tunnelState } from "./model.js";
import "./connections.css";

/** One read owner in the title band; other surfaces share its cached status. */
export function ConnectionStatusButton({ compact = false }: { readonly compact?: boolean } = {}): ReactElement {
  const t = useConnectionsT(); const state = useRuntimeState(); const gemini = useGeminiStatus({ active: true, owner: true });
  const panel = useConnectionPanel(); const [open, setOpen] = useState(false);
  const summary = bandSummary(state, gemini.data ?? null);
  // A configuration intent opens the modal drawer and dismisses only this presentation overlay.
  useEffect(() => { if (panel !== null) setOpen(false); }, [panel]);
  return <DialogTrigger isOpen={open} onOpenChange={setOpen}>
    <AriaButton className="connections-status-trigger" data-compact={compact} data-testid="connection-status"
      aria-label={t("connections.band.label", { summary: t(`connections.band.${summary.key}`) })}>
      <StatusGlyph kind={toneGlyph(summary.tone)} /><span className="connections-status-label">{t(`connections.band.${summary.key}`)}</span>
      <Icon name="chevron-down" />
    </AriaButton>
    <Popover className="sv-popover connections-status-popover" placement="bottom end" offset={6} data-testid="connection-popover">
      <AriaDialog className="connections-popover-content">
        <Heading slot="title" className="connections-title">{t("connections.title")}</Heading>
        <ConnectionRows active={open} testIds={false} />
        <p className="connections-muted connections-popover-note">{t("connections.sessionsNote")}</p>
        <Button size="sm" variant="ghost" onPress={() => { setOpen(false); intents.openOverview(); }}>{t("connections.band.overview")}</Button>
      </AriaDialog>
    </Popover>
  </DialogTrigger>;
}

/** Compact summary for narrow Overview and Simple; full rows fit the 340px secondary rail. */
export function ConnectionCards({ active, compact = false }: { readonly active: boolean; readonly compact?: boolean }): ReactElement {
  const t = useConnectionsT(); const state = useRuntimeState(); const gemini = useGeminiStatus({ active });
  if (!compact) return <section className="connections-section" aria-label={t("connections.title")}>
    <h2 className="connections-title">{t("connections.title")}</h2><ConnectionRows active={active} />
  </section>;
  const tunnel = state === null ? null : tunnelState(state); const running = state?.phase === "running";
  const items = [
    { id: "chatgpt" as const, name: t("connections.chatgpt"), tone: running && tunnel ? tunnel.tone : "neutral" as const,
      status: state === null ? t("connections.checking") : !running ? t("connections.hostOffline") : t(`connections.tunnel.${tunnel!.key}`) },
    { id: "gemini" as const, name: t("connections.gemini"), tone: geminiTone(gemini.data ?? null, running),
      status: gemini.isError && !gemini.data ? t("connections.unreadable") : !gemini.data ? t("connections.checking") : !running ? t("connections.hostOffline") : t(`connections.gemini.${gemini.data.phase}`) },
    { id: "host" as const, name: t("connections.runtime"), tone: runtimeTone(state),
      status: state === null ? t("connections.checking") : t(`connections.phase.${state.phase}`) },
  ];
  return <section className="connections-compact" aria-label={t("connections.title")} data-testid="connection-summary">
    {items.map(item => <AriaButton key={item.id} className="connections-compact-item" data-connection-config={item.id}
      aria-label={`${item.name}: ${item.status}`} onPress={() => intents.openConnection(item.id)}>
      <StatusGlyph kind={toneGlyph(item.tone)} /><span className="connections-compact-name">{item.name}</span>
      <span className="connections-compact-status" title={item.status}>{item.status}</span><Icon name="chevron-right" />
    </AriaButton>)}
  </section>;
}

/** Router intent survives ordinary navigation; closing unmounts and discards unsaved drawer fields. */
export function ConnectionDrawers(): ReactElement {
  const panel = useConnectionPanel();
  return <>{panel === "chatgpt" ? <ChatGptDrawer onClose={intents.closeConnection} /> :
    panel === "gemini" ? <GeminiDrawer onClose={intents.closeConnection} /> :
    panel === "host" ? <HostDrawer onClose={intents.closeConnection} /> : null}</>;
}
