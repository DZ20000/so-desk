import type { KeyboardEvent } from "react";

/**
 * Arrow/Home/End movement between the actionable rows of a list. Rows stay ordinary buttons, so
 * Enter, Space, Tab and pointer input keep their native behavior. Mark rows with data-roving-item.
 */
export function rovingListKeyDown(event: KeyboardEvent<HTMLElement>): void {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-roving-item]")]
    .filter((item) => !item.hasAttribute("disabled") && item.closest("[hidden],[inert]") === null);
  const index = items.indexOf(document.activeElement as HTMLElement);
  if (index < 0 || items.length === 0) return;
  event.preventDefault();
  const last = items.length - 1;
  const next = event.key === "Home" ? 0 : event.key === "End" ? last
    : event.key === "ArrowDown" ? Math.min(index + 1, last) : Math.max(index - 1, 0);
  items[next]?.focus();
}
