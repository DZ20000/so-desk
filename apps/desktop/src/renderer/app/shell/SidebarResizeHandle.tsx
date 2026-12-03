import { useEffect, useRef, useState, type ReactElement, type PointerEvent } from "react";
import { notify } from "../../state/notify.js";
import { useSidebarT } from "./sidebar-messages.js";
import { clampSidebarWidth, MIN_SIDEBAR_WIDTH, sidebarWidthMaximum, setSidebarWidth, useSidebarPreferences } from "./sidebar-preferences.js";

export interface SidebarResizeState {
  readonly width: number;
  readonly onPreview: (width: number | null) => void;
}
export function useSidebarWidth(): SidebarResizeState {
  const saved = useSidebarPreferences();
  const [preview, onPreview] = useState<number | null>(null);
  return { width: preview ?? saved.width, onPreview };
}

/** Pointer capture confines a drag to this separator; a cancelled drag never persists. */
export function SidebarResizeHandle({ width, onPreview }: SidebarResizeState): ReactElement {
  const t = useSidebarT();
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number; width: number } | null>(null);
  useEffect(() => {
    const resize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => { window.removeEventListener("resize", resize); onPreview(null); };
  }, [onPreview]);
  const commit = (next: number) => {
    try { setSidebarWidth(next); }
    catch { notify({ tone: "error", message: t("sidebar.saveFailed") }); }
    onPreview(null);
  };
  const finish = (event: PointerEvent<HTMLDivElement>, save: boolean) => {
    const active = drag.current;
    if (active === null || active.pointerId !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (save) commit(active.width); else onPreview(null);
  };
  const current = clampSidebarWidth(width, viewportWidth);
  return <div className="shell-sidebar-resize" data-testid="sidebar-resize" role="separator" tabIndex={0}
    aria-label={t("sidebar.resize")} aria-orientation="vertical"
    aria-valuemin={MIN_SIDEBAR_WIDTH} aria-valuemax={sidebarWidthMaximum(viewportWidth)} aria-valuenow={current}
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault(); event.currentTarget.focus();
      drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: current, width: current };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => {
      const active = drag.current;
      if (active === null || active.pointerId !== event.pointerId) return;
      active.width = clampSidebarWidth(active.startWidth + event.clientX - active.startX, window.innerWidth);
      onPreview(active.width);
    }}
    onPointerUp={event => finish(event, true)}
    onPointerCancel={event => finish(event, false)}
    onLostPointerCapture={event => finish(event, false)}
    onKeyDown={event => {
      if (event.key === "Escape" && drag.current !== null) {
        event.preventDefault(); const pointerId = drag.current.pointerId; drag.current = null;
        if (event.currentTarget.hasPointerCapture(pointerId)) event.currentTarget.releasePointerCapture(pointerId);
        onPreview(null); return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || drag.current !== null) return;
      const next = event.key === "ArrowLeft" ? current - 8 : event.key === "ArrowRight" ? current + 8
        : event.key === "Home" ? MIN_SIDEBAR_WIDTH : event.key === "End" ? sidebarWidthMaximum(viewportWidth) : null;
      if (next !== null) { event.preventDefault(); commit(clampSidebarWidth(next, viewportWidth)); }
    }} />;
}
