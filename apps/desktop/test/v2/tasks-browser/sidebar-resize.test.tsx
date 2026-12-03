// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderFeature } from "../settings/component-harness.js";
import { setupOverview } from "../overview/fixtures.js";
import { Sidebar } from "../../../src/renderer/app/shell/Sidebar.js";
import { useSidebarWidth } from "../../../src/renderer/app/shell/SidebarResizeHandle.js";
import { parseSidebarPreferences, readSidebarPreferences, setSidebarWidth, SIDEBAR_PREFERENCES_KEY } from "../../../src/renderer/app/shell/sidebar-preferences.js";

const originalWidth = window.innerWidth;
beforeEach(() => {
  setupOverview([]);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1360 });
  vi.stubGlobal("PointerEvent", class extends MouseEvent {
    readonly pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; }
  });
});
afterEach(() => {
  cleanup(); setSidebarWidth(248); vi.unstubAllGlobals(); vi.restoreAllMocks();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
});
function Harness({ rail = false }: { readonly rail?: boolean }) {
  const resize = useSidebarWidth();
  return <><output data-testid="preview-width">{resize.width}</output>
    <Sidebar route={{ id: "overview" }} rail={rail} resize={resize}/></>;
}
describe("Sidebar resizing", () => {
  it("previews captured pointer drags, saves only release, and cancels without overwriting the saved width", () => {
    renderFeature(<Harness/>);
    const separator = screen.getByRole("separator", { name: "Resize sidebar" });
    const captures = new Set<number>();
    Object.assign(separator, {
      setPointerCapture: (id: number) => captures.add(id),
      hasPointerCapture: (id: number) => captures.has(id),
      releasePointerCapture: (id: number) => captures.delete(id),
    });
    fireEvent.pointerDown(separator, { button: 0, pointerId: 7, clientX: 248 });
    fireEvent.pointerMove(separator, { pointerId: 7, clientX: 340 });
    expect(screen.getByTestId("preview-width").textContent).toBe("340");
    expect(readSidebarPreferences().width).toBe(248);
    fireEvent.pointerCancel(separator, { pointerId: 7 });
    expect(screen.getByTestId("preview-width").textContent).toBe("248");
    expect(captures.size).toBe(0);
    fireEvent.pointerDown(separator, { button: 0, pointerId: 8, clientX: 248 });
    fireEvent.pointerMove(separator, { pointerId: 8, clientX: 340 });
    fireEvent.pointerUp(separator, { pointerId: 8, clientX: 340 });
    expect(readSidebarPreferences().width).toBe(340);
    expect(parseSidebarPreferences(localStorage.getItem(SIDEBAR_PREFERENCES_KEY)).width).toBe(340);
    fireEvent.pointerDown(separator, { button: 0, pointerId: 9, clientX: 340 });
    fireEvent.pointerMove(separator, { pointerId: 9, clientX: 2000 });
    expect(screen.getByTestId("preview-width").textContent).toBe("400");
    fireEvent.keyDown(separator, { key: "Escape" });
    expect(captures.size).toBe(0);
    fireEvent.pointerUp(separator, { pointerId: 9 });
    expect(readSidebarPreferences().width).toBe(340);
    expect(screen.getByTestId("preview-width").textContent).toBe("340");
  });

  it("supports keyboard resizing, clamps a narrower viewport, and keeps the saved expanded width when using rail", () => {
    const view = renderFeature(<Harness/>);
    const separator = screen.getByRole("separator", { name: "Resize sidebar" });
    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(separator.getAttribute("aria-valuenow")).toBe("256");
    fireEvent.keyDown(separator, { key: "End" });
    expect(readSidebarPreferences().width).toBe(400);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1040 });
    act(() => window.dispatchEvent(new Event("resize")));
    expect(separator.getAttribute("aria-valuemax")).toBe("280");
    expect(separator.getAttribute("aria-valuenow")).toBe("280");
    expect(readSidebarPreferences().width).toBe(400);
    view.rerender(<Harness rail/>);
    expect(screen.queryByRole("separator")).toBeNull();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1360 });
    view.rerender(<Harness/>);
    expect(screen.getByRole("separator").getAttribute("aria-valuenow")).toBe("400");
    fireEvent.keyDown(screen.getByRole("separator"), { key: "Home" });
    expect(readSidebarPreferences().width).toBe(200);
  });
});
