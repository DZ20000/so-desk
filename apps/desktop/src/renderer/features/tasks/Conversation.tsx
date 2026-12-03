import { TaskExecutionClock } from "./TaskExecutionClock.js";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { isTaskWindow } from "../../platform/window-context.js";
import { TaskContinuationControl, TaskContinuationFeedback } from "./TaskContinuation.js";
import { useTaskContinuation } from "./continuation-state.js";
import { TaskWindowActions, TaskWindowReturn } from "./TaskWindowActions.js";
import { useNow } from "../../i18n/index.js";
import { intents, takeTaskFocus, useTaskFocusRequest } from "../../state/router.js";
import { useRuntimeState } from "../../state/runtime-state.js";
import { Button, Icon, IconButton, InfoBar, useElementWidth } from "../../ui/index.js";
import { useTaskBrowserT } from "./browser-messages.js";
import { Composer, useTaskMessageSnapshot } from "./Composer.js";
import { ArchivedTaskNotice } from "./ArchivedTaskNotice.js";
import { taskConversationFacts, taskMessages } from "./domain/index.js";
import { useConversationHistory } from "./history.js";
import { Inspector, PlanPanel } from "./Inspector.js";
import { MessageList, type MessageListHandle } from "./MessageList.js";
import { useTasksT } from "./messages.js";
import { CompanionTaskSwitcher } from "./CompanionTaskSwitcher.js";
import { LatestReport } from "./LatestReport.js";
import { resolveTaskPlan } from "./resolved-plan.js";
import { StepPreview } from "./StepPreview.js";
import { useTaskDetail } from "./queries.js";
import { composerPlaceholderKey, statusLineModel } from "./status-line.js";
import { StatusLine } from "./StatusLine.js";
import { PendingMessageFeedback, usePendingMessageNavigation } from "./PendingMessageNavigation.js";
import { collapseRun, setInspectorOpen, setPlanSheet, showInspectorTab, useExpandedRun, useInspector, usePlanSheet } from "./ui-state.js";
import { ExpandedRun } from "./ExpandedRun.js";
import { TaskElevationRequests } from "./TaskElevation.js";

/** Companion plan content occupies a bounded area directly above the composer. */
function PlanSheet({ id, title, onClose, children }: { readonly id: string; readonly title: string; readonly onClose: () => void; readonly children: ReactNode }): ReactElement {
  const tb = useTaskBrowserT();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { headingRef.current?.focus(); }, []);
  return (
    <aside id={id} className="tasks-sheet" data-testid="task-inspector" data-placement="docked" aria-labelledby={id + "-title"}
      onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); onClose(); } }}>
      <header className="tasks-inspector-head">
        <h2 id={id + "-title"} ref={headingRef} tabIndex={-1} className="tasks-inspector-title">{title}</h2>
        <IconButton icon="dismiss" size="sm" label={tb("tasks.inspector.close")} data-testid="task-inspector-close" onPress={onClose} />
      </header>
      <div className="tasks-inspector-body">{children}</div>
    </aside>
  );
}

export function Conversation({ taskId, active, mode, paired = false }: { readonly taskId: string; readonly active: boolean; readonly mode: "full" | "simple"; readonly paired?: boolean }): ReactElement {
  const t = useTasksT();
  const tb = useTaskBrowserT();
  const runtime = useRuntimeState();
  const taskWindow = isTaskWindow();
  const query = useTaskDetail(taskId, { active });
  const detail = query.detail;
  const now = useNow(detail?.task.execution?.state === "running" ? 1000 : 5000);
  const history = useConversationHistory(taskId, detail);
  const formalTask = detail !== null && detail.task.source !== "inferred";
  const archived = detail?.task.archivedAt != null || detail?.task.mergedIntoTaskId != null;
  const continuation = useTaskContinuation(taskId, { active, formal: formalTask && !archived, revision: JSON.stringify([
    detail?.newestMessageSequence, detail?.task.agent.id, detail?.task.agent.principalId, detail?.task.projectRoot, detail?.task.status,
  ]) });
  const pendingMessage = useMemo(() => [...history.messages].reverse().find(message => message.role === "user" && message.acknowledgedAt === null) ?? null, [history.messages]);
  const snapshot = useTaskMessageSnapshot(taskId);
  const focusRequest = useTaskFocusRequest();
  const inspector = useInspector(taskId);
  const wasInspectorOpen = useRef(false);
  const openingInspector = inspector.open && !wasInspectorOpen.current;
  useEffect(() => { wasInspectorOpen.current = inspector.open; }, [inspector.open]);
  const planSheet = usePlanSheet(taskId);
  const planId = useId();
  const expandedRun = useExpandedRun(taskId);
  const rootRef = useRef<HTMLElement>(null);
  const listRef = useRef<MessageListHandle>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const width = useElementWidth(rootRef);
  const [sentMessage, setSentMessage] = useState<{ readonly taskId: string; readonly id: string } | null>(null);

  // Saving invalidates the detail query; its message may reach the DOM later.
  useLayoutEffect(() => {
    if (!active || sentMessage?.taskId !== taskId || !history.messages.some(message => message.id === sentMessage.id)) return;
    listRef.current?.scrollToBottom();
    setSentMessage(null);
  }, [active, history.messages, sentMessage, taskId]);

  const model = useMemo(() => (detail === null ? null : statusLineModel(detail, runtime, now, history.messages)), [detail, runtime, now, history.messages]);
  const pendingNavigation = usePendingMessageNavigation(taskId, history, listRef, detail?.task.unreadUserMessageCount ?? 0);
  const hasAgent = detail === null ? true : taskConversationFacts(detail).hasAssignedAgent;
  const candidateIds = useMemo(() => new Set(snapshot.send.phase === "uncertain" ? snapshot.send.review?.candidates.map((message) => message.id) ?? [] : []), [snapshot.send]);

  // The entry point decides where focus lands; it is consumed once.
  useEffect(() => {
    if (!active || detail === null) return;
    const focus = takeTaskFocus(taskId);
    if (focus === "composer" && !archived) inputRef.current?.focus();
    else if (focus === "conversation" || (focus === "composer" && archived)) listRef.current?.focus();
  }, [active, archived, detail, focusRequest, taskId]);

  const plan = detail === null ? null : resolveTaskPlan(detail.task);
  const planLabel = plan === null || plan.total === 0 ? tb("tasks.inspector.plan")
    : tb("tasks.inspector.planCount", { current: plan.resolved, total: plan.total });
  const placeholderKey = composerPlaceholderKey(model);
  const placeholder = mode === "simple" || width < 520 ? t("tasks.composer.compact")
    : placeholderKey === "online" ? t("tasks.composer.online") : placeholderKey === "offline" ? t("tasks.composer.offline")
      : placeholderKey === "reply" ? t("tasks.composer.reply") : t("tasks.composer.unassigned");
  const sidebarPlan = mode === "full" && width >= 960;
  const planOpen = mode === "full" ? inspector.open : planSheet;
  const togglePlan = () => {
    if (mode === "full") {
      if (inspector.open) setInspectorOpen(taskId, false); else showInspectorTab(taskId, "plan");
    } else setPlanSheet(taskId, !planSheet);
  };

  /** Back returns to the Expand control of the same run when it is visible, otherwise to the messages. */
  const closeExpanded = () => {
    const runId = expandedRun;
    collapseRun(taskId);
    const trigger = runId === null ? null : rootRef.current?.querySelector<HTMLElement>(`[data-run-expand="${CSS.escape(runId)}"]`);
    if (trigger !== null && trigger !== undefined) trigger.focus(); else listRef.current?.focus();
  };
  /** Close returns focus to the real trigger; the composer draft and caret are untouched. */
  const closePlanSheet = () => {
    setPlanSheet(taskId, false);
    rootRef.current?.querySelector<HTMLElement>('[data-testid="task-plan-open"]')?.focus();
  };
  const renderDockedPlan = () => detail === null ? null : <>
    {planOpen ? mode === "full"
      ? <Inspector id={planId} task={detail.task} tab={inspector.tab} active={active} focusOnOpen={openingInspector} placement="docked" />
      : <PlanSheet id={planId} title={planLabel ?? tb("tasks.inspector.plan")} onClose={closePlanSheet}><PlanPanel task={detail.task} /></PlanSheet>
      : null}
    <Button variant="ghost" size="sm" className="tasks-plan-toggle" data-testid="task-plan-open"
      data-task-plan-id={taskId} aria-expanded={planOpen} aria-controls={planOpen ? planId : undefined} onPress={togglePlan}>
      <span>{planLabel}</span><Icon name="chevron-down" className={planOpen ? "tasks-plan-chevron-open" : undefined} />
    </Button>
  </>;
  const missing = query.error !== null && detail === null;
  return (
    <section ref={rootRef} className="tasks-conversation" data-testid="task-conversation" data-task-id={taskId} data-mode={mode} data-plan-layout={sidebarPlan ? "sidebar" : "docked"} aria-label={detail?.task.title ?? t("tasks.list.label")}>
      {paired ? <header className="tasks-column tasks-pane-heading">
        <h2>{detail?.task.title ?? t("tasks.list.label")}</h2>
        <span>{detail?.task.projectName}</span>
      </header> : null}
      {taskWindow ? <div className="tasks-column tasks-conversation-actions">
        <TaskWindowReturn taskId={taskId} />
      </div> : formalTask ? <div className="tasks-column tasks-conversation-actions">
        {archived ? null : <TaskContinuationControl view={continuation} />}
        {mode === "simple" || archived ? <TaskWindowActions taskId={taskId} paired={paired} /> : null}
      </div> : null}
      {detail === null ? null : <TaskExecutionClock execution={detail.task.execution} />}
      {taskWindow ? null : mode === "simple" ? paired ? null : <CompanionTaskSwitcher taskId={taskId} task={detail?.task ?? null} /> : detail === null ? null : (
        <div className="tasks-column tasks-conversation-summary">
          <LatestReport task={detail.task} ownerId={detail.task.agent.id} />
          {active ? <StepPreview task={detail.task} onOpenPlan={() => showInspectorTab(taskId, "plan")} /> : null}
        </div>
      )}
      <div className="tasks-conversation-body">
        <div className="tasks-thread">
          {query.error === null ? null : (
            <div className="tasks-column tasks-thread-notice">
              <InfoBar tone="error" action={missing
                ? <Button size="sm" onPress={() => intents.openTasksBrowser()}>{t("tasks.list.backToTasks")}</Button>
                : <Button size="sm" onPress={() => { void query.refresh(); }}>{t("tasks.list.retry")}</Button>}>
                {missing ? t("tasks.list.missing") : t("tasks.list.readFailed")}
              </InfoBar>
            </div>
          )}
          <TaskElevationRequests taskId={taskId} requests={detail?.elevationRequests} />
          <div className="tasks-stream-host">
            <MessageList
              historySourceTaskIds={detail?.history?.sourceTaskIds}
              ref={listRef}
              taskId={taskId}
              messages={history.messages}
              contextSummaries={detail?.contextSummaries}
              messageCount={detail?.task.messageCount ?? history.messages.length}
              loading={query.loading}
              active={active}
              hasAgent={hasAgent}
              candidateIds={candidateIds}
              canLoadOlder={history.canLoadOlder}
              loadingOlder={history.loadingOlder}
              olderError={history.olderError}
              onLoadOlder={() => { void history.loadOlder(); }}
              owner={detail?.task.agent}
            />
            {expandedRun === null ? null : <ExpandedRun taskId={taskId} runId={expandedRun} active={active} onClose={closeExpanded} />}
          </div>
          <div className="tasks-column tasks-thread-footer">
            {!sidebarPlan && detail !== null && archived ? <div className="tasks-plan-dock">{renderDockedPlan()}</div> : null}
            {archived && detail !== null ? <ArchivedTaskNotice task={detail.task} /> : <>
            <TaskContinuationFeedback view={continuation} message={pendingMessage}
              needsContinuation={detail?.task.status === "succeeded" || detail?.task.status === "cancelled" || detail?.task.agent.presence !== "online"} />
            <PendingMessageFeedback navigation={pendingNavigation} onRefresh={() => { void query.refresh(); }} />
            <StatusLine model={model} onShowPending={pendingNavigation.show} pendingBusy={pendingNavigation.busy || history.loadingOlder}
              showStep={mode === "simple" || detail?.task.latestReport != null} />
            {!sidebarPlan && detail !== null ? <div className="tasks-plan-dock">{renderDockedPlan()}</div> : null}
            <Composer
              taskId={taskId}
              detail={detail}
              placeholder={placeholder}
              attention={model?.kind === "waiting-user"}
              textAreaRef={inputRef}
              onSaved={(saved) => {
                const send = taskMessages.get(saved).send;
                if (saved === taskId && send.phase === "saved") setSentMessage({ taskId: saved, id: send.receipt.id });
              }}
              onEscape={() => { inputRef.current?.blur(); listRef.current?.focus(); }}
              onShowMessage={(id) => listRef.current?.scrollToMessage(id)}
            />
            </>}
          </div>
        </div>
        {sidebarPlan && inspector.open && detail !== null
          ? <Inspector id={planId} task={detail.task} tab={inspector.tab} active={active} focusOnOpen={openingInspector} placement="sidebar" /> : null}
      </div>
    </section>
  );
}
