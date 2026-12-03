import { useEffect, useSyncExternalStore } from "react";
import { taskGroups } from "../../features/tasks/model.js";
import { readCollapsedTasks } from "../../features/tasks/task-visibility.js";
import { readCachedTaskEntries } from "../../features/tasks/queries.js";
import { focusedTaskId } from "../../features/tasks/comparison-state.js";
import { toggleInspector } from "../../features/tasks/ui-state.js";
import { notify } from "../../state/notify.js";
import { intents, readRoute } from "../../state/router.js";
import { readUiSettings, setLayoutPreference } from "../../state/ui-settings.js";
import { shellMessages } from "./messages.js";
import { openTaskJump } from "./TaskJump.js";

const NARROW_QUERY = "(max-width: 859.98px)";

function subscribeNarrow(listener: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const media = window.matchMedia(NARROW_QUERY);
  media.addEventListener?.("change", listener);
  return () => media.removeEventListener?.("change", listener);
}

/** Below 860 CSS px the sidebar becomes an icon rail. This is layout, never a saved preference. */
export function useNarrowWindow(): boolean {
  return useSyncExternalStore(
    subscribeNarrow,
    () => typeof window.matchMedia === "function" && window.matchMedia(NARROW_QUERY).matches,
    () => false,
  );
}

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.closest("input, textarea, select, [contenteditable], [role='combobox']") !== null;
}

function stepTask(direction: 1 | -1): void {
  const collapsed = readCollapsedTasks();
  const groups = taskGroups(readCachedTaskEntries().filter((entry) => collapsed[entry.task.id] !== true));
  // Use business order rather than the movable conversation anchor, so successive keys cannot cycle.
  const order = [...groups.current, ...groups.attention].map((entry) => entry.task.id);
  if (order.length === 0) return;
  const route = readRoute();
  const current = route.id === "tasks" && route.taskId !== undefined ? order.indexOf(route.taskId) : -1;
  const next = current < 0 ? (direction === 1 ? 0 : order.length - 1) : Math.min(Math.max(current + direction, 0), order.length - 1);
  if (next !== current) intents.openTask(order[next]!);
}

/** Global keys: Ctrl+K, Ctrl+B, Ctrl+Alt+B, Alt+↑/↓ and “/”. Nothing here starts work. */
export function useShellShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const key = event.key.toLowerCase();
      const modalOpen = document.querySelector(".sv-modal-overlay") !== null;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && key === "k") {
        if (!modalOpen) { event.preventDefault(); openTaskJump(); }
        return;
      }
      if (modalOpen) return;
      const full = readUiSettings().saved.experienceMode === "full";
      if (event.ctrlKey && event.altKey && key === "b") {
        const route = readRoute();
        if (route.id === "tasks" && route.taskId !== undefined) { event.preventDefault(); toggleInspector(focusedTaskId(route.taskId)); }
        return;
      }
      if (event.ctrlKey && !event.altKey && !event.shiftKey && key === "b" && full) {
        event.preventDefault();
        void setLayoutPreference({ sidebarCollapsed: !readUiSettings().saved.sidebarCollapsed })
          .catch(() => notify({ tone: "error", message: shellMessages.t("shell.sidebar.saveFailed") }));
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        stepTask(event.key === "ArrowDown" ? 1 : -1);
        return;
      }
      if (event.key === "/" && !event.ctrlKey && !event.altKey && !event.metaKey && !isTyping(event.target)) {
        const route = readRoute();
        if (route.id !== "tasks" || route.taskId === undefined) return;
        const id = focusedTaskId(route.taskId);
        const pane = document.querySelector<HTMLElement>(`[data-testid="task-conversation"][data-task-id="${CSS.escape(id)}"]`);
        const input = pane?.querySelector<HTMLTextAreaElement>('[data-testid="message-input"]');
        if (input != null && !input.disabled && input.closest("[hidden],[inert]") === null) { event.preventDefault(); input.focus(); }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
