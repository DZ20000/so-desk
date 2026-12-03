import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { Menu, MenuItem, Popover, SubmenuTrigger, Text } from "react-aria-components";
import { canonicalTaskConversationUrl, type DesktopTaskDetail } from "../../../shared.js";
import { useTaskOrganizationT } from "../../features/tasks/organization-messages.js";
import { taskMessagesCatalog } from "../../features/tasks/messages.js";
import { readTaskPreviewDetail } from "../../features/tasks/queries.js";
import { desktopApi } from "../../platform/bridge.js";
import { copyText } from "../../platform/clipboard.js";
import { notify } from "../../state/notify.js";
import { useRuntimeEpoch } from "../../state/runtime-state.js";
import { Icon } from "../../ui/index.js";
import { useSidebarT } from "./sidebar-messages.js";

type Link = NonNullable<DesktopTaskDetail["relatedConversations"]>[number];
const destination = (link: Link) => link.title + " · " + (link.kind === "codex" ? "Codex" : "ChatGPT");

async function copyLink(url: string): Promise<void> {
  const copied = await copyText(url);
  notify({ tone: copied ? "success" : "error", message: taskMessagesCatalog.t(copied ? "tasks.list.copied" : "tasks.list.copyFailed") });
}

/** Mounted only while the row menu is open. Re-read the registration before offering a destination. */
export function SidebarTaskMenu({taskId, label, pinned, hasWindows, onAction}: {
  readonly taskId: string;
  readonly label: string;
  readonly pinned: boolean;
  readonly hasWindows: boolean;
  readonly onAction: (action: "pin" | "beside" | "window" | "link" | "merge") => void;
}): ReactElement {
  const t = useSidebarT();
  const organize = useTaskOrganizationT();
  const epoch = useRuntimeEpoch();
  const query = useQuery({
    queryKey: ["sidebar-related-conversations", epoch, taskId],
    queryFn: async ({ signal }) => {
      const detail = await readTaskPreviewDetail(taskId, { epoch, signal });
      return (detail.relatedConversations ?? []).filter(link => canonicalTaskConversationUrl(link.kind, link.url) === link.url);
    },
    retry: false, refetchOnMount: "always",
  });
  const links = query.isFetching || query.isError ? [] : query.data ?? [];
  const current = links[0];
  const openRelated = desktopApi().openRelatedConversation;
  const open = async (link: Link) => {
    try { await openRelated?.(taskId, link.url); }
    catch { notify({tone:"error", message:t("sidebar.openFailed")}); }
  };
  const explanation = current ? destination(current) :
    t(query.isFetching ? "sidebar.readingRelated" : query.isError ? "sidebar.relatedUnavailable" : "sidebar.noRelated");
  return <Menu className="sv-menu shell-conversation-actions" aria-label={label}>
    <MenuItem id="copy-current" textValue={t("sidebar.copyCurrentLink")} className="sv-menu-item"
      isDisabled={!current} onAction={()=>{ if (current) void copyLink(current.url); }}>
      <span className="sv-menu-text"><Text slot="label">{t("sidebar.copyCurrentLink")}</Text>
        <Text slot="description" className="shell-copy-destination">{explanation}</Text></span>
    </MenuItem>
    <SubmenuTrigger>
      <MenuItem id="related" className="sv-menu-item" textValue={t("sidebar.relatedConversations")} isDisabled={!current}>
        {t("sidebar.relatedConversations")}<Icon name="chevron-right" className="shell-action-chevron"/>
      </MenuItem>
      <Popover className="sv-popover sv-menu-popover" placement="end top" offset={2}>
        <Menu className="sv-menu shell-related-conversations" aria-label={t("sidebar.relatedConversations")}
          items={links.flatMap(link => [{link,copy:false},{link,copy:true}])}>
          {({link,copy}) => <MenuItem id={(copy ? "copy:" : "open:") + link.url}
            textValue={copy ? t("sidebar.copyRelatedLink",{title:destination(link)}) : destination(link)}
            aria-label={copy ? t("sidebar.copyRelatedLink",{title:destination(link)}) : destination(link)}
            isDisabled={!copy && !openRelated} className={copy ? "sv-menu-item shell-related-copy" : "sv-menu-item shell-related-open"}
            onAction={()=>{if (copy) void copyLink(link.url); else void open(link);}}>
            {copy ? <Icon name="copy"/> : <span className="sv-truncate">{destination(link)}</span>}
          </MenuItem>}
        </Menu>
      </Popover>
    </SubmenuTrigger>
    <MenuItem id="pin" className="sv-menu-item" onAction={()=>onAction("pin")}>{t(pinned ? "sidebar.unpin" : "sidebar.pin")}</MenuItem>
    <MenuItem id="beside" className="sv-menu-item" onAction={()=>onAction("beside")}>{t("sidebar.openBeside")}</MenuItem>
    {hasWindows && <MenuItem id="window" className="sv-menu-item" onAction={()=>onAction("window")}>{t("sidebar.openWindow")}</MenuItem>}
    <MenuItem id="link" className="sv-menu-item" isDisabled={!desktopApi().organizeTasks} onAction={()=>onAction("link")}>{organize("organization.linkAction")}</MenuItem>
    <MenuItem id="merge" className="sv-menu-item" isDisabled={!desktopApi().organizeTasks} onAction={()=>onAction("merge")}>{organize("organization.mergeAction")}</MenuItem>
  </Menu>;
}
