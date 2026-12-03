import { useEffect, useRef, useState, type ReactElement } from "react";
import { Button as AriaButton, Dialog as AriaDialog, DialogTrigger, Popover } from "react-aria-components";
import { useTaskWorkspace, type TaskEntry } from "../../features/tasks/queries.js";
import { intents, type Route } from "../../state/router.js";
import { Icon, IconButton } from "../../ui/index.js";
import { useShellT } from "./messages.js";
import { useSidebarT } from "./sidebar-messages.js";
import { SidebarConversations } from "./SidebarConversations.js";
import { SidebarResizeHandle, type SidebarResizeState } from "./SidebarResizeHandle.js";
import { openTaskJump } from "./TaskJump.js";
import { NewConversationComposer } from "./NewConversationComposer.js";
import { useConversationT } from "./conversation-messages.js";
import "./sidebar.css";

export function Sidebar({ route, rail, resize }: { readonly route: Route; readonly rail: boolean; readonly resize?: SidebarResizeState | undefined }): ReactElement {
  const t = useShellT(); const s = useSidebarT();
  const c = useConversationT();
  const [composerOpen, setComposerOpen] = useState<boolean | null>(null);
  const workspace = useTaskWorkspace();
  const recentRef = useRef<HTMLHeadingElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  useEffect(() => { if (!rail) setPickerOpen(false); }, [rail]);
  const open = (entry: TaskEntry) => {
    setPickerOpen(false);
    intents.openTask(entry.task.id, {
      focus: entry.task.status === "waiting-user" && entry.task.unreadUserMessageCount === 0 ? "composer" : "conversation",
    });
  };
  const conversations = <section className="shell-live" aria-label={s("sidebar.conversations")}>
    <header className="shell-picker-heading">
      <h2>{s("sidebar.conversations")}</h2>
      <div className="shell-conversation-heading-actions">
        <AriaButton className="sv-icon-button" data-size="sm" aria-label={c("conversation.new")} onPress={() => { setPickerOpen(false); setComposerOpen(true); }}>
          <img src={new URL("./assets/conversation-add.svg", import.meta.url).href} width="16" height="16" alt=""/>
        </AriaButton>
        <IconButton icon="search" size="sm" label={t("shell.live.jump")} onPress={() => { setPickerOpen(false); openTaskJump(); }}/>
      </div>
    </header>
    <SidebarConversations route={route} workspace={workspace} onOpen={open} recentRef={recentRef}/>
  </section>;
  return <nav className="shell-sidebar" aria-label={s("sidebar.conversations")} data-rail={rail}>
    {rail ? <DialogTrigger isOpen={pickerOpen} onOpenChange={setPickerOpen}>
      <AriaButton className="sv-icon-button" data-testid="nav-tasks" aria-label={s("sidebar.conversations")}><Icon name="chat"/></AriaButton>
      <Popover className="sv-popover shell-picker-popover" placement="right top" offset={4}>
        <AriaDialog aria-label={s("sidebar.conversations")}>{conversations}</AriaDialog>
      </Popover>
    </DialogTrigger> : conversations}
    {!rail && resize !== undefined && <SidebarResizeHandle {...resize}/>}
    {composerOpen !== null && <NewConversationComposer isOpen={composerOpen} onClose={finished => setComposerOpen(finished ? null : false)}/>}
  </nav>;
}
