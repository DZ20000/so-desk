import { useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactElement } from "react";
import { Popover } from "react-aria-components";
import { Button, Icon } from "../../ui/index.js";
import { useTaskActivityT } from "./activity-messages.js";
import { useTaskPlanPreview } from "./step-preview-query.js";
import type { ResolvedTaskPlan, TaskPlanSource } from "./resolved-plan.js";
import "./step-preview.css";

/** The same resolved list can be used in the full inspector without a second progress model. */
export function TaskStepList({ plan }: { readonly plan: ResolvedTaskPlan }): ReactElement {
  const t = useTaskActivityT();
  return <ol className="tasks-preview-steps">
    {plan.steps.map((step, index) => <li key={step.id} className="tasks-preview-step" data-status={step.status}>
      <span className="tasks-preview-step-number">{index + 1}</span>
      <span className="tasks-preview-step-title">{step.title}</span>
      <span className="tasks-preview-step-state">{t(`tasks.activity.step.${step.status}`)}</span>
    </li>)}
  </ol>;
}

export function StepPreview({ task, onOpenPlan, triggerTestId = "task-step-preview-trigger" }: {
  readonly task: TaskPlanSource;
  readonly onOpenPlan: () => void;
  readonly triggerTestId?: string | undefined;
}): ReactElement {
  const t = useTaskActivityT();
  const headingId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLSpanElement>(null);
  const popoverRef = useRef<HTMLElement>(null);
  const closeTimer = useRef<number | null>(null);
  const hovered = useRef(false);
  const focused = useRef(false);
  const dismissed = useRef(false);
  const [open, setOpen] = useState(false);
  const preview = useTaskPlanPreview(task, open);
  const { plan } = preview;
  const clearClose = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  const show = () => { clearClose(); if (!dismissed.current) setOpen(true); };
  const deferClose = () => {
    clearClose();
    closeTimer.current = window.setTimeout(() => {
      if (!hovered.current && !focused.current) setOpen(false);
    }, 150);
  };
  const enter = () => { hovered.current = true; dismissed.current = false; show(); };
  const leave = () => { hovered.current = false; deferClose(); };
  const focus = () => { focused.current = true; show(); };
  const blur = (event: FocusEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && (containerRef.current?.contains(next) || popoverRef.current?.contains(next))) return;
    focused.current = false; dismissed.current = false; deferClose();
  };
  const dismiss = () => { clearClose(); dismissed.current = true; setOpen(false); };
  const keyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); dismiss(); }
  };
  useEffect(() => () => { if (closeTimer.current !== null) window.clearTimeout(closeTimer.current); }, []);
  useEffect(() => { dismissed.current = false; setOpen(false); }, [task.id]);
  const label = plan.loaded && plan.total > 0
    ? t("tasks.activity.stepCount", { resolved: plan.resolved, total: plan.total }) : t("tasks.activity.steps");
  return <span ref={containerRef} className="tasks-step-preview" onMouseEnter={enter} onMouseLeave={leave}
    onFocusCapture={focus} onBlurCapture={blur} onKeyDownCapture={keyDown}>
    <Button buttonRef={triggerRef} className="tasks-step-trigger" variant="ghost" size="sm"
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? headingId + "-content" : undefined}
      data-testid={triggerTestId} onPress={() => { dismiss(); onOpenPlan(); }}>
      <span>{label}</span><Icon name="chevron-down" />
    </Button>
    <Popover triggerRef={triggerRef} isOpen={open} isNonModal
      onOpenChange={(next) => { if (next) show(); else dismiss(); }}
      className="sv-popover tasks-step-popover" placement="bottom start" offset={4}>
      <section ref={popoverRef} id={headingId + "-content"} role="dialog" aria-labelledby={headingId}
        data-testid="task-step-preview" onMouseEnter={enter} onMouseLeave={leave}
        onFocusCapture={focus} onBlurCapture={blur} onKeyDownCapture={keyDown}>
        <header className="tasks-step-preview-heading">
          <span id={headingId}>{plan.loaded && plan.total > 0
            ? t("tasks.activity.stepHeading", { resolved: plan.resolved, total: plan.total }) : t("tasks.activity.steps")}</span>
          <span className="tasks-step-preview-escape">Esc</span>
        </header>
        {preview.loading ? <p className="tasks-step-preview-status" role="status">{t("tasks.activity.stepsLoading")}</p>
          : preview.failed ? <div className="tasks-step-preview-feedback">
            <p className="tasks-step-preview-status" role="status">{t("tasks.activity.stepsFailed")}</p>
            <Button size="sm" onPress={preview.retry}>{t("tasks.activity.retry")}</Button>
          </div>
          : plan.total === 0 ? <p className="tasks-step-preview-status">{t("tasks.activity.stepsEmpty")}</p>
            : <TaskStepList plan={plan} />}
      </section>
    </Popover>
  </span>;
}
