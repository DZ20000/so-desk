import { useEffect, useRef, type ReactElement } from "react";
import { Button } from "../../ui/index.js";
import { useInspectorT } from "./inspector-messages.js";
import { RunDetail } from "./Runs.js";

/**
 * One run's output over the message stream only. The status line and composer below stay usable,
 * the message list stays mounted underneath, and nothing here starts, re-runs or cancels by itself.
 */
export function ExpandedRun({ taskId, runId, active, onClose }: {
  readonly taskId: string; readonly runId: string; readonly active: boolean; readonly onClose: () => void;
}): ReactElement {
  const ti = useInspectorT();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { headingRef.current?.focus(); }, [runId]);
  return (
    <section className="tasks-expanded-run" data-testid="task-run-expanded" data-task-id={taskId} data-run-id={runId}
      aria-labelledby={`expanded-run-${taskId}`}
      onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); onClose(); } }}>
      <header className="tasks-expanded-head">
        <Button size="sm" variant="ghost" icon="chevron-left" onPress={onClose} data-testid="task-run-collapse">{ti("tasks.runs.collapse")}</Button>
        <h2 id={`expanded-run-${taskId}`} ref={headingRef} tabIndex={-1} className="tasks-inspector-title">{ti("tasks.runs.expandedTitle")}</h2>
      </header>
      <div className="tasks-expanded-body">
        <RunDetail key={runId} runId={runId} active={active} showTaskLink={false} />
      </div>
    </section>
  );
}
