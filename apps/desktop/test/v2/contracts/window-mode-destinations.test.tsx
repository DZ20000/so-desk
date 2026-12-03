// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
const { changeMode } = vi.hoisted(() => ({ changeMode: vi.fn(async () => {}) }));
vi.mock("../../../src/renderer/state/ui-settings.js", async (original) => ({
  ...await original<typeof import("../../../src/renderer/state/ui-settings.js")>(), setExperienceMode: changeMode,
}));
import { WorkbenchMenu } from "../../../src/renderer/app/shell/WorkbenchMenu.js";
import { Band } from "../../../src/renderer/app/shell/Band.js";
import { activateLocale } from "../../../src/renderer/i18n/index.js";
import { ICON_PATHS } from "../../../src/renderer/ui/icon-paths.js";
import { renderFeature, clearFeatureQueries } from "../settings/component-harness.js";
import { setupOverview } from "../overview/fixtures.js";

afterEach(() => { cleanup(); clearFeatureQueries(); changeMode.mockClear(); });
describe("window mode destinations", () => {
  it.each([
    ["en", "Companion window", "Back to Workbench"],
    ["zh-CN", "伴随窗口", "返回工作台"],
  ] as const)("opens Companion from the application menu and returns to Workbench in %s", async (locale, enter, exit) => {
    setupOverview([]);
    await act(async () => { activateLocale(locale); });
    const view = renderFeature(<><WorkbenchMenu route={{ id: "overview" }} compact={false}/><Band route={{ id: "overview" }} mode="simple" rail={false}/></>);
    fireEvent.click(screen.getByTestId("shell-menu"));
    const open = await screen.findByRole("menuitem", { name: enter });
    fireEvent.click(open);
    await waitFor(() => expect(changeMode).toHaveBeenLastCalledWith("simple"));
    const back = screen.getByRole("button", { name: exit });
    await act(async () => { back.focus(); });
    expect((await screen.findByRole("tooltip")).textContent).toBe(exit);
    expect(back.textContent).toBe("");
    expect(back.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 16 16");
    expect(back.querySelector("path")?.getAttribute("d")).toBe(ICON_PATHS.home.paths[0]!.d);
    expect(back.querySelector("path")?.getAttribute("d")).not.toBe(ICON_PATHS.maximize.paths[0]!.d);
    fireEvent.click(back);
    await waitFor(() => expect(changeMode).toHaveBeenLastCalledWith("full"));
    view.rerender(<WorkbenchMenu route={{ id: "overview" }} compact/>);
    const trigger = screen.getByTestId("shell-menu");
    expect(trigger.textContent).toBe("");
    fireEvent.click(trigger);
    expect(await screen.findByRole("menuitem", { name: enter })).toBeDefined();
  });
});
