import { useEffect, type ReactElement } from "react";
import { InfoBar } from "../../ui/index.js";
import { useActionLock, useFeatureState } from "../../state/feature-state.js";
import { InactiveWorkspaceError } from "./actions.js";
import { useSettingsT } from "./messages.js";

export interface SettingsFeedback { readonly tone: "success" | "warning" | "error"; readonly message: string; readonly detail?: string }
export function useSettingAction(key: string) {
  const lock = useActionLock("settings:action:" + key);
  const [feedback, setFeedback] = useFeatureState<SettingsFeedback | null>("settings:feedback:" + key, null);
  const t = useSettingsT();
  useEffect(() => {
    if (feedback?.tone !== "success") return;
    const timer = window.setTimeout(() => setFeedback(current => current === feedback ? null : current), 4000);
    return () => window.clearTimeout(timer);
  }, [feedback, setFeedback]);
  const run = async (action: () => Promise<string | void>): Promise<void> => {
    await lock.run(async () => {
      setFeedback(null);
      try { const message = await action(); if (message) setFeedback({ tone: "success", message }); }
      catch (error) { setFeedback({ tone: "error", message: error instanceof InactiveWorkspaceError ? t("inactiveScope") : t("operationFailed"),
        ...(error instanceof Error && !(error instanceof InactiveWorkspaceError) ? { detail: error.message } : {}) }); }
    });
  };
  return { locked: lock.locked, run, feedback, setFeedback };
}
export function SettingsFeedbackBar({ feedback, active }: { feedback: SettingsFeedback | null; active: boolean }): ReactElement | null {
  if (feedback?.tone === "success") return <p role={active ? "status" : undefined} className="settings-secondary settings-feedback-success">{feedback.message}</p>;
  return feedback === null ? null : <div role={active ? "status" : undefined} className="settings-feedback">
    <InfoBar tone={feedback.tone} title={feedback.message}>{feedback.detail}</InfoBar>
  </div>;
}
