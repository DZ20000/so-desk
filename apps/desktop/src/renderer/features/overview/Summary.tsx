import type { ReactElement } from "react";
import { intents } from "../../state/router.js";
import { useRuntimeState } from "../../state/runtime-state.js";
import { Button } from "../../ui/index.js";
import { useGeminiStatus } from "../connections/actions.js";
import { useConnectionsT } from "../connections/messages.js";
import { tunnelState } from "../connections/model.js";
import { useOverviewT } from "./messages.js";

/** One quiet line; each part opens its shared drawer, which stays the only configuration surface. */
export function OverviewSummary({ active }: { readonly active: boolean }): ReactElement {
  const t = useOverviewT(); const c = useConnectionsT();
  const runtime = useRuntimeState();
  const gemini = useGeminiStatus({ active });
  const root = runtime?.activeDesktopWorkspace?.root ?? runtime?.workspaceRoot ?? null;
  const name = root?.replace(/[\\/]+$/u, "").split(/[\\/]/u).at(-1) ?? t("overview.noWorkspace");
  const running = runtime?.phase === "running";
  const chatStatus = runtime === null ? c("connections.checking") : !running ? c("connections.hostOffline")
    : c(`connections.tunnel.${tunnelState(runtime).key}`);
  const geminiStatus = gemini.isError && !gemini.data ? c("connections.unreadable") : !gemini.data ? c("connections.checking")
    : !running ? c("connections.hostOffline") : c(`connections.gemini.${gemini.data.phase}`);
  const manageWorkspace = () => intents.openSettings("security", runtime?.activeDesktopWorkspace?.id ?? null);
  return <section className="overview-summary" aria-label={t("overview.connections")} data-testid="overview-summary">
    <div className="overview-summary-line" data-testid="connection-summary">
      <Button size="sm" variant="ghost" onPress={() => intents.openConnection("chatgpt")} data-connection-config="chatgpt" data-testid="chatgpt-config"
        aria-label={`ChatGPT: ${chatStatus}`}>ChatGPT · {chatStatus}</Button>
      <Button size="sm" variant="ghost" onPress={() => intents.openConnection("gemini")} data-connection-config="gemini" data-testid="gemini-config"
        aria-label={`Gemini: ${geminiStatus}`}>Gemini · {geminiStatus}</Button>
      <Button size="sm" variant="ghost" onPress={manageWorkspace} data-testid="overview-manage-workspace"
        aria-label={`${t("overview.workspace")}: ${name}. ${t("overview.manage")}`}>{t("overview.workspace")} · {name}</Button>
    </div>
    {runtime !== null && root === null && <div className="overview-setup">
      <Button variant="secondary" onPress={manageWorkspace}>{t("overview.setup.workspace")}</Button>
      <Button variant="ghost" onPress={() => intents.openConnection("chatgpt")}>{t("overview.setup.client")}</Button>
    </div>}
  </section>;
}
