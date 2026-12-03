import type { ReactElement, ReactNode } from "react";
import type { DesktopRuntimeState } from "../../../shared.js";
import { useActionLock } from "../../state/feature-state.js";
import { intents } from "../../state/router.js";
import { useRuntimeState } from "../../state/runtime-state.js";
import { Button, IconButton, MenuButton, StatusGlyph, type MenuItemSpec } from "../../ui/index.js";
import {
  LOCKS, copyGeminiUrl, copyTunnelId, refreshChatGpt, refreshGemini, runChatGptPrimary, runGeminiPrimary, runRuntime, useGeminiStatus,
} from "./actions.js";
import { useConnectionsT } from "./messages.js";
import { TUNNEL_ID_PATTERN, chatGptAction, geminiAction, geminiTone, runtimeTone, toneGlyph, tunnelState, type RowAction, type Tone } from "./model.js";
import "./connections.css";

type T = ReturnType<typeof useConnectionsT>;

function actionLabel(action: RowAction, t: T): string {
  return action === "open-host" ? t("connections.action.openHost") : action === "configure" ? t("connections.action.configure")
    : action === "stop" ? t("connections.action.stop") : t("connections.action.start");
}

interface RowProps {
  readonly id: "chatgpt" | "gemini" | "host";
  readonly name: string;
  readonly tone: Tone;
  readonly status: string;
  readonly title?: string | undefined;
  readonly configLabel: string;
  readonly testIds: boolean;
  readonly menu: readonly MenuItemSpec[];
  readonly onMenu: (id: string) => void;
  readonly primary?: ReactNode | undefined;
}

function Row(props: RowProps): ReactElement {
  const t = useConnectionsT();
  return (
    <div className="connections-row" data-connection={props.id} data-tone={props.tone}>
      <div className="connections-row-head">
        <span className="connections-row-name">{props.name}</span>
        <span className="connections-row-tools">
          <IconButton
            icon="settings" size="sm" label={props.configLabel}
            data-connection-config={props.id}
            data-testid={props.testIds ? `${props.id}-config` : undefined}
            onPress={() => intents.openConnection(props.id)}
          />
          <MenuButton label={t("connections.action.more", { name: props.name })} size="sm" items={props.menu} onAction={props.onMenu} />
        </span>
      </div>
      <div className="connections-row-status">
        <StatusGlyph kind={toneGlyph(props.tone)} />
        <span className="connections-row-text sv-truncate" title={props.title ?? props.status}>{props.status}</span>
        {props.primary === undefined ? null : <span className="connections-row-primary">{props.primary}</span>}
      </div>
    </div>
  );
}

function runtimeStatus(state: DesktopRuntimeState | null, t: T): string {
  if (state === null) return t("connections.checking");
  const phase = t(`connections.phase.${state.phase}`);
  return state.phase === "running" ? `${phase} · ${t("connections.sessions", { count: state.sessionCount })}` : phase;
}

/**
 * ChatGPT, Gemini and the local runtime. Each row has at most one primary action; configuration and
 * secondary actions stay icon buttons. Session totals are never attributed to one provider.
 */
export function ConnectionRows({ active, testIds = true }: { readonly active: boolean; readonly testIds?: boolean | undefined }): ReactElement {
  const t = useConnectionsT();
  const state = useRuntimeState();
  const gemini = useGeminiStatus({ active });
  const chatLock = useActionLock(LOCKS.chatgpt);
  const geminiLock = useActionLock(LOCKS.gemini);
  const runtimeLock = useActionLock(LOCKS.runtime);
  const hostRunning = state?.phase === "running";
  const status = gemini.data ?? null;

  const tunnel = state === null ? null : tunnelState(state);
  const chatAction = state === null ? null : chatGptAction(state);
  const chatStatus = state === null ? t("connections.checking") : !hostRunning ? t("connections.hostOffline") : t(`connections.tunnel.${tunnel!.key}`);
  const geminiStatus = gemini.isError && status === null ? t("connections.unreadable")
    : status === null ? t("connections.checking") : !hostRunning ? t("connections.hostOffline") : t(`connections.gemini.${status.phase}`);
  const nextGemini = geminiAction(state, status);

  return (
    <div className="connections-rows" data-testid={testIds ? "connection-rows" : undefined}>
      <Row
        id="chatgpt" name={t("connections.chatgpt")} testIds={testIds}
        tone={!hostRunning || tunnel === null ? "neutral" : tunnel.tone}
        status={chatStatus} title={state?.secureTunnel.errorMessage ?? undefined}
        configLabel={t("connections.action.configureChatgpt")}
        menu={[
          { id: "copy", label: t("connections.action.copyTunnelId"), icon: "copy", disabled: !TUNNEL_ID_PATTERN.test(state?.secureTunnel.tunnelId ?? "") },
          { id: "refresh", label: t("connections.action.refresh"), icon: "sync", disabled: !hostRunning },
        ]}
        onMenu={(id) => { if (state === null) return; if (id === "copy") void copyTunnelId(state); else void chatLock.run(refreshChatGpt); }}
        primary={chatAction === null ? undefined : (
          <Button variant="primary" size="sm" busy={chatLock.locked} onPress={() => { void chatLock.run(() => runChatGptPrimary(state!)); }}>{actionLabel(chatAction, t)}</Button>
        )}
      />
      <Row
        id="gemini" name={t("connections.gemini")} testIds={testIds}
        tone={geminiTone(status, hostRunning)} status={geminiStatus} title={status?.lastError ?? undefined}
        configLabel={t("connections.action.configureGemini")}
        menu={[
          { id: "copy", label: t("connections.action.copyUrl"), icon: "copy", disabled: !status?.configuration?.publicMcpUrl },
          { id: "refresh", label: t("connections.action.refresh"), icon: "sync" },
        ]}
        onMenu={(id) => { if (id === "copy") void copyGeminiUrl(status); else void geminiLock.run(refreshGemini); }}
        primary={status === null && hostRunning ? undefined : (
          <Button variant="primary" size="sm" busy={geminiLock.locked} onPress={() => { void geminiLock.run(() => runGeminiPrimary(state, status)); }}>{actionLabel(nextGemini, t)}</Button>
        )}
      />
      <Row
        id="host" name={t("connections.runtime")} testIds={testIds}
        tone={runtimeTone(state)} status={runtimeStatus(state, t)} title={state?.errorMessage ?? t("connections.sessionsNote")}
        configLabel={t("connections.action.host")}
        menu={[
          { id: "start", label: t("connections.action.start"), disabled: state === null || hostRunning || state.phase === "starting" },
          { id: "stop", label: t("connections.action.stop"), disabled: !hostRunning },
          { id: "refresh", label: t("connections.action.refresh"), icon: "sync", disabled: state === null },
        ]}
        onMenu={(id) => { void runtimeLock.run(() => runRuntime(id === "start" ? "start" : id === "stop" ? "stop" : "refresh")); }}
        primary={state === null || hostRunning || state.phase === "starting" || state.phase === "stopping" ? undefined : (
          <Button variant="primary" size="sm" busy={runtimeLock.locked} onPress={() => { void runtimeLock.run(() => runRuntime("start")); }}>{t("connections.action.start")}</Button>
        )}
      />
    </div>
  );
}
