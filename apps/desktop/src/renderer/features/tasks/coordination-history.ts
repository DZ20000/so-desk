import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TaskCoordinationOperatorInbox } from "../../../shared.js";
import { readFeatureState, useFeatureState, writeFeatureState } from "../../state/feature-state.js";
import { readRuntimeEpoch, useRuntimeEpoch } from "../../state/runtime-state.js";
import { queryClient } from "../../state/query.js";
import { mergeTaskCoordinationLatestPage, mergeTaskCoordinationOlderPage } from "./coordination-integrity.js";
import { errorMessage, readTaskCoordinationPage, taskCoordinationQueryKey, useTaskCoordination } from "./queries.js";

interface RetainedInbox {
  readonly inbox: TaskCoordinationOperatorInbox | null;
  readonly latestPage: TaskCoordinationOperatorInbox | null;
}
const EMPTY: RetainedInbox = { inbox: null, latestPage: null };

export interface TaskCoordinationHistoryView {
  readonly inbox: TaskCoordinationOperatorInbox | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly error: string | null;
  readonly stale: boolean;
  readonly loadingOlder: boolean;
  readonly olderError: string | null;
  readonly canLoadOlder: boolean;
  refresh(): Promise<void>;
  loadOlder(): Promise<void>;
}

/**
 * Coordination has its own inbox, cursor and failure state. It never alters conversation receipts.
 * Latest reads merge into retained history; a latest refresh supersedes an unfinished older read.
 * Cache identity includes the real runtime generation, and every operation is read-only.
 */
export function useTaskCoordinationHistory(taskId: string, options: { readonly active: boolean }): TaskCoordinationHistoryView {
  const epoch = useRuntimeEpoch();
  const key = `tasks:coordination-history:${epoch}:${taskId}`;
  const query = useTaskCoordination(taskId, options);
  const [retained] = useFeatureState<RetainedInbox>(key, EMPTY);
  const [status, setStatus] = useState({ key, loading: false, error: null as string | null });
  const session = useRef({
    key, active: options.active, token: 0,
    controller: null as AbortController | null, inflight: null as Promise<void> | null,
  });
  const view = useMemo((): { readonly value: RetainedInbox; readonly error: string | null } => {
    const page = query.data;
    if (page === undefined || page === retained.latestPage) return { value: retained, error: null };
    try {
      if (retained.latestPage !== null && Date.parse(page.generatedAt) < Date.parse(retained.latestPage.generatedAt)) {
        throw new Error("Coordination inbox returned an older snapshot.");
      }
      return { value: { inbox: mergeTaskCoordinationLatestPage(retained.inbox, page), latestPage: page }, error: null };
    } catch (error) {
      return { value: retained, error: errorMessage(error) };
    }
  }, [query.data, retained]);
  const latest = useRef({ key, active: options.active, inbox: view.value.inbox, page: query.data, fetching: query.isFetching });
  latest.current = { key, active: options.active, inbox: view.value.inbox, page: query.data, fetching: query.isFetching };

  const cancelOlder = useCallback(() => {
    const current = session.current;
    session.current = { ...current, token: current.token + 1, controller: null, inflight: null };
    current.controller?.abort();
  }, []);

  useEffect(() => {
    cancelOlder();
    session.current = { ...session.current, key, active: options.active };
    setStatus({ key, loading: false, error: null });
    return () => {
      session.current = { ...session.current, active: false };
      cancelOlder();
    };
  }, [cancelOlder, key, options.active]);

  useEffect(() => {
    if (view.value === retained || latest.current.key !== key || readRuntimeEpoch() !== epoch) return;
    // An asynchronous older-page commit can happen before an earlier render's passive effect.
    if (readFeatureState<RetainedInbox>(key) === retained) writeFeatureState(key, view.value);
  }, [epoch, key, retained, view.value]);

  useEffect(() => {
    if (session.current.controller === null) return;
    cancelOlder();
    setStatus(previous => previous.key === key ? { ...previous, loading: false } : previous);
  }, [cancelOlder, key, query.data, query.isFetching]);

  const loadOlder = useCallback((): Promise<void> => {
    const current = session.current;
    const start = latest.current;
    if (!current.active || !start.active || current.key !== key || start.key !== key || readRuntimeEpoch() !== epoch) {
      return Promise.resolve();
    }
    if (current.inflight !== null) return current.inflight;
    if (start.fetching || queryClient.isFetching({ queryKey: taskCoordinationQueryKey(taskId, epoch), exact: true }) > 0 ||
      start.inbox === null || start.inbox.nextBeforeSequence === null) return Promise.resolve();
    const before = start.inbox.nextBeforeSequence;
    const token = current.token + 1;
    const controller = new AbortController();
    session.current = { ...current, token, controller };
    const owned = () => session.current.token === token && session.current.key === key && session.current.active &&
      latest.current.key === key && latest.current.active && latest.current.page === start.page &&
      !latest.current.fetching && queryClient.isFetching({ queryKey: taskCoordinationQueryKey(taskId, epoch), exact: true }) === 0 &&
      readRuntimeEpoch() === epoch;
    setStatus({ key, loading: true, error: null });
    const work = readTaskCoordinationPage(taskId, before, { epoch, signal: controller.signal })
      .then(page => {
        if (!owned() || latest.current.inbox === null) return;
        const inbox = mergeTaskCoordinationOlderPage(latest.current.inbox, page, before);
        const cache = readFeatureState<RetainedInbox>(key) ?? view.value;
        writeFeatureState(key, { inbox, latestPage: cache.latestPage });
        setStatus({ key, loading: false, error: null });
      })
      .catch((error: unknown) => {
        if (owned()) setStatus({ key, loading: false, error: errorMessage(error) });
      })
      .finally(() => {
        if (session.current.token !== token) return;
        session.current = { ...session.current, controller: null, inflight: null };
        if (owned()) setStatus(previous => ({ ...previous, loading: false }));
      });
    session.current = { ...session.current, inflight: work };
    return work;
  }, [epoch, key, taskId, view.value]);

  const refresh = useCallback(async (): Promise<void> => {
    if (!session.current.active || latest.current.key !== key || readRuntimeEpoch() !== epoch) return;
    cancelOlder();
    setStatus({ key, loading: false, error: null });
    await query.refetch({ cancelRefetch: false });
  }, [cancelOlder, epoch, key, query.refetch]);

  const own = status.key === key ? status : { loading: false, error: null };
  const error = view.error ?? (query.isError ? errorMessage(query.error) : null);
  return {
    inbox: view.value.inbox,
    loading: options.active && view.value.inbox === null && query.isPending,
    refreshing: query.isFetching,
    error,
    stale: view.value.inbox !== null && error !== null,
    loadingOlder: own.loading,
    olderError: own.error,
    canLoadOlder: view.value.inbox !== null && view.value.inbox.nextBeforeSequence !== null,
    refresh,
    loadOlder,
  };
}
