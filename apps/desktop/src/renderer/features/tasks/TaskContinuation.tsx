import { useEffect, useRef, useState, type ReactElement } from "react";
import type { TaskContinuationStatus, TaskContinuationTarget, TaskContinuationTargetPage } from "@sovereign/control-plane-contract";
import type { DesktopTaskMessage } from "../../../shared.js";
import { desktopApi } from "../../platform/bridge.js";
import { readRuntimeEpoch } from "../../state/runtime-state.js";
import { Button, Checkbox, Dialog, Radio, RadioGroup, Skeleton } from "../../ui/index.js";
import { useContinuationT } from "./continuation-messages.js";
import { continuationTargetKey, validateContinuationTargets, type TaskContinuationView } from "./continuation-state.js";
import { readInEpoch } from "./queries.js";
import "./continuation.css";

type TargetEntry = TaskContinuationTargetPage["targets"][number];
type Kind = TaskContinuationTarget["kind"];
const KINDS: readonly Kind[] = ["chatgpt", "codex"];
const kindName = (kind: Kind) => kind === "chatgpt" ? "ChatGPT" : "Codex";

function ContinuationChooser({ view, initial, onClose }: {
  readonly view: TaskContinuationView; readonly initial: TaskContinuationStatus; readonly onClose: () => void;
}): ReactElement {
  const t = useContinuationT();
  const [expectedGeneration, setExpectedGeneration] = useState(initial.generation);
  const [selected, setSelected] = useState(initial.binding === null ? "" : continuationTargetKey(initial.binding.target));
  const [fallback, setFallback] = useState(initial.binding?.allowAiwebFallback ?? false);
  const [targets, setTargets] = useState<readonly TargetEntry[]>([]);
  const [cursors, setCursors] = useState<Partial<Record<Kind, string | null>>>({});
  const [native, setNative] = useState<Partial<Record<Kind, TaskContinuationTargetPage["native"]>>>({});
  const [loading, setLoading] = useState(true);
  const [readFailed, setReadFailed] = useState(false);
  const [writeFailed, setWriteFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const reading = useRef<AbortController | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; reading.current?.abort(); }; }, []);

  const load = async (more: boolean) => {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    setLoading(true); setReadFailed(false);
    const kinds = KINDS.filter(kind => !more || cursors[kind] != null);
    const results = await Promise.allSettled(kinds.map(async kind => {
      const cursor = more ? cursors[kind] ?? undefined : undefined;
      const page = validateContinuationTargets(kind, await readInEpoch({ epoch: view.epoch, signal: controller.signal },
        () => desktopApi().listTaskContinuationTargets!({ taskId: view.taskId, kind, limit: 20, ...(cursor === undefined ? {} : { cursor }) })));
      if (cursor !== undefined && cursor === page.nextCursor) throw new Error("Conversation cursor did not advance.");
      return { kind, page };
    }));
    if (!alive.current || controller.signal.aborted || view.epoch !== readRuntimeEpoch()) return;
    const accepted = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    setTargets(previous => {
      const merged = new Map((more ? previous : []).map(entry => [continuationTargetKey(entry.target), entry]));
      for (const { page } of accepted) for (const entry of page.targets) merged.set(continuationTargetKey(entry.target), entry);
      return [...merged.values()];
    });
    setCursors(previous => ({ ...(more ? previous : {}), ...Object.fromEntries(accepted.map(({ kind, page }) => [kind, page.nextCursor])) }));
    setNative(previous => ({ ...(more ? previous : {}), ...Object.fromEntries(accepted.map(({ kind, page }) => [kind, page.native])) }));
    setReadFailed(results.some(result => result.status === "rejected"));
    setLoading(false);
  };
  useEffect(() => { void load(false); }, [attempt, view.taskId, view.epoch]);

  const current = view.status;
  const changed = current !== null && current.generation !== expectedGeneration;
  const selection = targets.find(entry => continuationTargetKey(entry.target) === selected);
  const canFallback = selection?.target.kind === "chatgpt" && current?.aiwebFallbackConfigured === true;
  const needsFallback = selection?.nativeRouteSupported === false;
  const change = async (operation: () => Promise<TaskContinuationStatus>) => {
    if (busy || changed) return;
    setBusy(true); setWriteFailed(false);
    try { await view.change(operation); if (alive.current) onClose(); }
    catch { if (alive.current) setWriteFailed(true); }
    finally { if (alive.current) setBusy(false); }
  };
  const refresh = async () => {
    if (busy) return;
    const fresh = await view.refresh();
    // Generation acceptance is explicit; never silently overwrite another window's choice.
    if (fresh === null || !alive.current || view.epoch !== readRuntimeEpoch()) return;
    if (fresh.taskId !== view.taskId || !Number.isSafeInteger(fresh.generation)) { setReadFailed(true); return; }
    setExpectedGeneration(fresh.generation);
    setSelected(fresh.binding === null ? "" : continuationTargetKey(fresh.binding.target));
    setFallback(fresh.binding?.allowAiwebFallback ?? false);
    setWriteFailed(false); setAttempt(value => value + 1);
  };
  const footer = <>
    {current?.binding == null ? null : <Button variant="ghost" isDisabled={busy || changed}
      data-testid="continuation-unbind" onPress={() => { void change(() => desktopApi().unbindTaskContinuation!({ taskId: view.taskId, expectedGeneration })); }}>{t("continuation.unbind")}</Button>}
    <Button variant="ghost" isDisabled={busy} onPress={onClose}>{t("continuation.cancel")}</Button>
    <Button isDisabled={busy || changed || selection === undefined || current === null || (needsFallback && !(canFallback && fallback))} busy={busy}
      data-testid="continuation-bind" onPress={() => {
        if (selection !== undefined) void change(() => desktopApi().bindTaskContinuation!({
          taskId: view.taskId, expectedGeneration, target: selection.target, allowAiwebFallback: canFallback && fallback,
        }));
      }}>{t("continuation.bind")}</Button>
  </>;
  const unavailable = KINDS.filter(kind => native[kind] !== undefined && native[kind] !== "ready");
  return <Dialog className="task-continuation-dialog" title={t("continuation.title")} isOpen
    onOpenChange={open => { if (!open) onClose(); }} isDismissable={!busy} footer={footer}>
    <p className="task-continuation-note">{t("continuation.intro")}</p>
    {changed || writeFailed ? <p className="task-continuation-note" role="alert">{t(changed ? "continuation.changed" : "continuation.changeFailed")}</p> : null}
    {readFailed ? <p className="task-continuation-note" role="alert">{t("continuation.targetsFailed")}</p> : null}
    {unavailable.map(kind => <p key={kind} className="task-continuation-note">
      {kindName(kind)} · {t(`continuation.native.${native[kind] as Exclude<TaskContinuationTargetPage["native"], "ready">}`)}
    </p>)}
    {loading && targets.length === 0 ? <Skeleton lines={3} /> : null}
    {!loading && targets.length === 0 ? <p className="task-continuation-note">{t("continuation.none")}</p> : null}
    {targets.length === 0 ? null : <div className="task-continuation-options">
      <RadioGroup label={t("continuation.choose")} labelHidden value={selected} isDisabled={busy}
        onChange={value => { setSelected(value); setFallback(false); }}>
        {targets.map(entry => <Radio key={continuationTargetKey(entry.target)} value={continuationTargetKey(entry.target)}
          title={entry.title || entry.target.threadId}
          description={kindName(entry.target.kind) + (entry.target.hostId === null ? "" : " · " + entry.target.hostId)}
          trailing={t(entry.nativeRouteSupported === false ? "continuation.fallbackOnly" : `continuation.activity.${entry.activity}`)} />)}
      </RadioGroup>
    </div>}
    {KINDS.some(kind => cursors[kind] != null) ? <Button size="sm" variant="ghost" isDisabled={loading || busy}
      onPress={() => { void load(true); }}>{t("continuation.more")}</Button> : null}
    <p className="task-continuation-note">{t(needsFallback ? "continuation.nativeUnavailableFallback" : "continuation.busyHint")}</p>
    {selection?.target.kind === "codex" ? <p className="task-continuation-note">{t("continuation.codexNativeOnly")}</p>
      : <>
        <Checkbox label={t("continuation.fallback")} isSelected={canFallback && fallback}
          isDisabled={busy || !canFallback} onChange={setFallback} testId="continuation-fallback" />
        {current?.aiwebFallbackConfigured === false ? <p className="task-continuation-note">{t("continuation.fallbackUnavailable")}</p> : null}
      </>}
    <Button size="sm" variant="ghost" isDisabled={busy || loading} onPress={() => { void refresh().catch(() => setReadFailed(true)); }}>{t("continuation.refresh")}</Button>
  </Dialog>;
}

export function TaskContinuationControl({ view }: { readonly view: TaskContinuationView }): ReactElement | null {
  const t = useContinuationT();
  const [open, setOpen] = useState(false);
  useEffect(() => { if (!view.active) setOpen(false); }, [view.active]);
  if (!view.supported) return null;
  const binding = view.status?.binding;
  return <div className="task-continuation-control">
    <Button size="sm" variant="ghost" busy={view.loading} data-testid="continuation-choose"
      onPress={() => { if (view.status === null) { void view.refresh().catch(() => null); } else setOpen(true); }}>
      {view.failed ? t("continuation.readFailed") : binding == null ? t("continuation.choose") : t("continuation.bound", { kind: kindName(binding.target.kind) })}
    </Button>
    {open && view.status !== null ? <ContinuationChooser view={view} initial={view.status} onClose={() => setOpen(false)} /> : null}
  </div>;
}

export function TaskContinuationFeedback({ view, message, needsContinuation }: {
  readonly view: TaskContinuationView; readonly message: DesktopTaskMessage | null; readonly needsContinuation: boolean;
}): ReactElement | null {
  const t = useContinuationT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!view.supported || view.status === null || message === null || message.acknowledgedAt !== null) return null;
  const status = view.status;
  const dispatch = status.dispatches.find(item => item.userMessageId === message.id && item.bindingGeneration === status.generation);
  let label: Parameters<typeof t>[0];
  if (status.availability === "stale") label = "continuation.stale";
  else if (status.binding === null) { if (!needsContinuation) return null; label = "continuation.savedUnbound"; }
  else if (status.availability === "paused") label = "continuation.paused";
  else if (dispatch === undefined || dispatch.status === "superseded") label = "continuation.earlier";
  else if (dispatch.status === "unknown") label = "continuation.unknown";
  else if (dispatch.status === "accepted") label = "continuation.accepted";
  else if (dispatch.status === "claimed") label = "continuation.claimed";
  else if (dispatch.status === "queued" || dispatch.nextCheckAt !== null) label = "continuation.queued";
  else label = "continuation.notSent";
  const canRetry = status.availability === "ready" && dispatch?.status === "definitelyNotSent" && dispatch.nextCheckAt === null;
  const retry = async () => {
    if (busy || !canRetry) return;
    setBusy(true); setFailed(false);
    try { await view.change(() => desktopApi().retryTaskContinuation!({ taskId: view.taskId, userMessageId: message.id, expectedGeneration: status.generation })); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  };
  return <div className="task-continuation-feedback" data-testid="continuation-feedback" aria-live="polite">
    <span>{t(failed ? "continuation.changeFailed" : label)}</span>
    {canRetry ? <Button size="sm" variant="ghost" busy={busy} data-testid="continuation-retry"
      onPress={() => { void retry(); }}>{t("continuation.retry")}</Button> : null}
  </div>;
}
