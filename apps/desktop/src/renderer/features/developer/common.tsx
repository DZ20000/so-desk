import { useLayoutEffect, useRef, type ReactNode } from "react";
import { copyText } from "../../platform/clipboard.js";
import { useFeatureState } from "../../state/feature-state.js";
import { intents } from "../../state/router.js";
import { notify } from "../../state/notify.js";
import { Button, Disclosure, InfoBar, LevelChip, PageToolbar, StatusGlyph } from "../../ui/index.js";
import { useT } from "./messages.js";

import { explainError } from "./hooks.js";
export { useDeveloperContext, useDeveloperOperation, useExternalRefresh, useToolQuery, explainError } from "./hooks.js";

export function RuntimeNotice({ running }: { running: boolean }) {
  const t = useT();
  return running ? null : <InfoBar tone="info" action={<Button variant="ghost" onPress={() => intents.openConnection("host")}>{t("openConnections")}</Button>}>{t("runtimeStopped")}</InfoBar>;
}
export function ReadFailure({ error, retry }: { error: unknown; retry: () => void }) {
  const t = useT();
  return error ? <InfoBar tone="warning" title={t("readFailed")} action={<Button variant="ghost" onPress={retry}>{t("retry")}</Button>}>
    <Disclosure title={t("details")} variant="inline"><p className="developer-detail">{explainError(error, t)}</p></Disclosure>
  </InfoBar> : null;
}
export function ActionFailure({ error }: { error: string | null }) {
  const t = useT();
  return error === null ? null : <InfoBar tone="warning" title={t("actionFailed")}><p className="developer-detail">{error}</p></InfoBar>;
}
export function ToolToolbar({ available, label, actions, level = "L3" }: {
  available: boolean | undefined; label: string; actions: ReactNode; level?: "L2" | "L3";
}) {
  return <PageToolbar start={<div className="developer-inline"><span className="developer-capability" data-available={available} role="status"><StatusGlyph kind={available === true ? "ok" : available === false ? "warning" : "neutral"}/><span>{label}</span></span><LevelChip level={level}/></div>} end={actions}/>;
}
export function PermissionDetails({ children }: { children?: ReactNode }) {
  const t = useT();
  return <Disclosure title={t("permissions")} variant="inline"><p className="developer-detail">{t("directAction")}</p>{children}</Disclosure>;
}
export function TextOutput({ value, identity, label }: { value: string; identity: string; label: string }) {
  const [position, setPosition] = useFeatureState("developer:scroll:" + identity, { top: 0, following: true });
  const ref = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (node) node.scrollTop = position.following ? node.scrollHeight : position.top;
  }, [value, identity]);
  return <pre ref={ref} className="developer-output" tabIndex={0} aria-label={label} data-testid="scroll-region" data-region={identity}
    onScroll={event => { const node = event.currentTarget; setPosition({ top: node.scrollTop, following: node.scrollHeight - node.clientHeight - node.scrollTop <= 32 }); }}>{value}</pre>;
}
export function CopyButton({ text }: { text: string }) {
  const t = useT();
  return <Button variant="ghost" size="sm" icon="copy" isDisabled={!text} onPress={() => void copyText(text).then(ok => notify({ tone: ok ? "success" : "error", message: t(ok ? "copied" : "copyFailed") }))}>{t("copy")}</Button>;
}
