import { TaskDuplicateDialog } from "../../features/tasks/TaskDuplicateDialog.js";
import { TaskExecutionClock } from "../../features/tasks/TaskExecutionClock.js";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { requestTaskComparison, startTaskComparison } from "../../features/tasks/comparison-state.js";
import type { TaskEntry } from "../../features/tasks/queries.js";
import { compactAge } from "../../features/tasks/TaskRow.js";
import { useTaskWindowT } from "../../features/tasks/task-window-messages.js";
import { taskWindows } from "../../platform/window-context.js";
import { notify } from "../../state/notify.js";
import { intents } from "../../state/router.js";
import { Icon } from "../../ui/index.js";
import { useSidebarT } from "./sidebar-messages.js";
import { SidebarTaskMenu } from "./SidebarTaskMenu.js";
import { sidebarAgentActivityAt } from "./sidebar-activity.js";
import { Button, MenuTrigger, Popover, Tooltip, TooltipTrigger } from "react-aria-components";
import { useQuery } from "@tanstack/react-query";
import { formatDateTime, useLocale, useNow } from "../../i18n/index.js";
import { useRuntimeEpoch } from "../../state/runtime-state.js";
import { queryClient } from "../../state/query.js";
import { taskDetailQueryKey, readTaskPlanPreview } from "../../features/tasks/queries.js";
import { taskPlanPreviewQueryKey } from "../../features/tasks/step-preview-query.js";
import type { DesktopTaskDetail } from "../../../shared.js";

function TaskLocation({entry}: {readonly entry: TaskEntry}): ReactElement {
  const t = useSidebarT(); const epoch = useRuntimeEpoch(); const id = entry.task.id;
  const cached = queryClient.getQueryData<DesktopTaskDetail>(taskDetailQueryKey(id,epoch))?.task.createdAt;
  const preview = useQuery({queryKey:taskPlanPreviewQueryKey(id,epoch),queryFn:({signal})=>readTaskPlanPreview(id,{epoch,signal}),
    enabled:cached === undefined, staleTime:Infinity, retry:false});
  const created = cached ?? (preview.data?.id === id ? preview.data.createdAt : undefined);
  return <><span>{entry.projectName}</span><span>{entry.projectRoot}</span>
    {created ? <time dateTime={created}>{t("sidebar.created",{time:formatDateTime(created)})}</time> :
      <span>{t(preview.isPending ? "sidebar.readingTime" : "sidebar.noCreationTime")}</span>}</>;
}

export function SidebarTaskRow({ entry, currentId, pinned, compact, onOpen, onPin }: {
  readonly entry: TaskEntry;
  readonly currentId: string | undefined;
  readonly pinned: boolean;
  readonly compact?: boolean;
  readonly onOpen: (entry: TaskEntry) => void;
  readonly onPin: (id: string, pinned: boolean) => void;
}): ReactElement {
  const t = useSidebarT();
  const tw = useTaskWindowT();
  const id = entry.task.id;
  const locale = useLocale(); const now = useNow(10_000);
  const updated = sidebarAgentActivityAt(entry.task);
  const windows = taskWindows();
  const [menuOpen, setMenuOpen] = useState(false);
  const [organization, setOrganization] = useState<"link" | "merge" | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuLabel = t("sidebar.actions", {title:entry.task.title});
  const showMenu = () => { trigger.current?.focus({preventScroll:true}); setMenuOpen(true); };
  useEffect(() => {
    if (!menuOpen) return;
    const document = trigger.current?.ownerDocument;
    // Chromium retargets right-clicks on the modal popover's inert surroundings to body.
    const preventBodyMenu = (event: MouseEvent) => { if (event.target === document?.body) event.preventDefault(); };
    document?.addEventListener("contextmenu", preventBodyMenu);
    return () => document?.removeEventListener("contextmenu", preventBodyMenu);
  }, [menuOpen]);
  const act = (key: string) => {
    if (key === "link" || key === "merge") { setMenuOpen(false); setOrganization(key); return; }
    if (key === "pin") onPin(id, !pinned);
    else if (key === "window") void windows?.open(id, { beside: false }).catch(() => notify({ tone: "error", message: tw("taskWindow.failed") }));
    else if (key === "beside") {
      if (currentId && currentId !== id) startTaskComparison(currentId, id);
      else { intents.openTask(id); requestTaskComparison(id); }
    }
  };
  return <><div className="shell-conversation-row" role="listitem" data-project-child={compact || undefined}
    onContextMenu={event=>{event.preventDefault(); showMenu();}}
    onKeyDown={event=>{
      if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) { event.preventDefault(); showMenu(); }
    }}>
    <TooltipTrigger delay={400} closeDelay={0} isDisabled={menuOpen}>
      <Button className="sv-row shell-task-choice" data-testid="task-entry" data-task-id={id} data-roving-item=""
        data-recorded-status={entry.task.status} aria-label={entry.task.title} {...(currentId===id ? {"aria-current":"page" as const} : {})} onPress={()=>onOpen(entry)}>
        <span className="sv-truncate">{entry.task.title}</span>
        {entry.task.execution ? <TaskExecutionClock execution={entry.task.execution} compact />
          : updated && <time className="tasks-row-age" dateTime={updated}>{compactAge(updated,now,locale)}</time>}
      </Button>
      <Tooltip className="shell-task-tooltip" placement="right" offset={6} data-testid="sidebar-task-tooltip">
        <TaskLocation entry={entry}/>
      </Tooltip>
    </TooltipTrigger>
    <MenuTrigger isOpen={menuOpen} onOpenChange={setMenuOpen}>
      <Button ref={trigger} className="sv-icon-button" data-variant="ghost" data-size="sm" aria-label={menuLabel}
        data-testid="sidebar-conversation-menu" data-conversation-id={id}><Icon name="more"/></Button>
      <Popover className="sv-popover sv-menu-popover" placement="bottom end" offset={1}>
        <SidebarTaskMenu taskId={id} label={menuLabel} pinned={pinned} hasWindows={windows !== null} onAction={act}/>
      </Popover>
    </MenuTrigger>
  </div>
    {organization ? <TaskDuplicateDialog operation={organization}
      source={{ taskId:id, title:entry.task.title, status:entry.task.status, projectId:entry.projectId, projectName:entry.projectName }}
      onClose={()=>setOrganization(null)} /> : null}
  </>;
}
