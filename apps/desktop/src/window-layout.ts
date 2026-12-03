import { screen, type BrowserWindow, type Rectangle } from "electron";
import type { WindowLayoutMode } from "./window-chrome-contract.js";

export function compactWindowBounds(bounds: Rectangle, workArea: Rectangle): Rectangle {
  const width = Math.min(480, workArea.width);
  const height = Math.min(720, workArea.height);
  return {
    x: Math.max(workArea.x, Math.min(bounds.x, workArea.x + workArea.width - width)),
    y: Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - height)),
    width, height,
  };
}

/** Fixed design dimensions, never accepted through renderer IPC. */
export function createWindowLayout(window: BrowserWindow): (mode: WindowLayoutMode) => void {
  let mode: WindowLayoutMode = "full";
  let fullBounds: Rectangle | null = null;
  let fullMaximized = false;
  return next => {
    if (next === mode) return;
    const previousBounds = window.getNormalBounds();
    const previousMaximized = window.isMaximized();
    const previousMinimum = window.getMinimumSize();
    const workArea = screen.getDisplayMatching(window.getBounds()).workArea;
    if (workArea.width <= 0 || workArea.height <= 0) throw new Error("The window work area is unavailable.");
    try {
      if (previousMaximized) window.unmaximize();
      if (next === "simple") {
        window.setMinimumSize(Math.min(360, workArea.width), Math.min(560, workArea.height));
        window.setBounds(compactWindowBounds(previousBounds, workArea));
        fullBounds = previousBounds;
        fullMaximized = previousMaximized;
      } else {
        window.setMinimumSize(1040, 680);
        window.setBounds(fullBounds ?? { ...previousBounds, width: 1360, height: 860 });
        if (fullMaximized) window.maximize();
      }
      mode = next;
    } catch (error) {
      if (window.isMaximized()) window.unmaximize();
      window.setMinimumSize(previousMinimum[0]!, previousMinimum[1]!);
      window.setBounds(previousBounds);
      if (previousMaximized) window.maximize();
      throw error;
    }
  };
}
