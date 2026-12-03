import type { SovereignWindowChromeApi, WindowChromeState } from "../window-chrome-contract.js";

interface WindowChromeOptions {
  readonly api: SovereignWindowChromeApi;
  readonly dragRegion: HTMLElement;
  readonly minimize: HTMLButtonElement;
  readonly maximize: HTMLButtonElement;
  readonly close: HTMLButtonElement;
  readonly labels: { readonly maximize: string; readonly restore: string };
  readonly onError: () => void;
}

/** Mounts shell controls without owning the surrounding layout or styling. */
export function createWindowChromeController(options: WindowChromeOptions): { refresh(): Promise<void>; destroy(): void } {
  const { api, dragRegion, minimize, maximize, close } = options;
  const cleanup: Array<() => void> = [];
  let disposed = false;
  let revision = 0;
  let pending = false;
  dragRegion.dataset.windowDrag = api.dragMode;
  for (const button of [minimize, maximize, close]) button.type = "button";

  function render(state: WindowChromeState): void {
    if (disposed) return;
    dragRegion.ownerDocument.documentElement.dataset.windowMaterial = state.material;
    maximize.dataset.maximized = String(state.maximized);
    maximize.setAttribute("aria-label", state.maximized ? options.labels.restore : options.labels.maximize);
    maximize.title = state.maximized ? options.labels.restore : options.labels.maximize;
  }

  async function refresh(): Promise<void> {
    const current = ++revision;
    try {
      const state = await api.readState();
      if (!disposed && current === revision) render(state);
    } catch { if (!disposed && current === revision) options.onError(); }
  }

  async function act(operation: () => Promise<void>, refreshAfter = false): Promise<void> {
    if (disposed || pending) return;
    pending = true;
    ++revision;
    try { await operation(); if (refreshAfter && !disposed) await refresh(); }
    catch { if (!disposed) options.onError(); }
    finally { pending = false; }
  }

  function click(button: HTMLButtonElement, operation: () => Promise<void>, refreshAfter = false): void {
    const listener = () => { if (!button.disabled) void act(operation, refreshAfter); };
    button.addEventListener("click", listener);
    cleanup.push(() => button.removeEventListener("click", listener));
  }
  click(minimize, () => api.minimize());
  click(maximize, () => api.toggleMaximize(), true);
  click(close, () => api.close());
  if (api.dragMode === "command") {
    const startDragging = api.startDragging.bind(api);
    const pointer = (event: MouseEvent) => {
      const target = event.target;
      if (event.button !== 0 || !(target instanceof Element) || target.closest("button,a,input,textarea,select,[contenteditable],[data-no-drag]")) return;
      event.preventDefault();
      void act(event.detail === 2 ? () => api.toggleMaximize() : startDragging, event.detail === 2);
    };
    dragRegion.addEventListener("mousedown", pointer);
    cleanup.push(() => dragRegion.removeEventListener("mousedown", pointer));
  }
  cleanup.push(api.onStateChanged(state => { ++revision; render(state); }));
  return {
    refresh,
    destroy() { if (!disposed) { disposed = true; ++revision; cleanup.forEach(remove => remove()); } },
  };
}
