// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { createComponentApi, clearFeatureQueries, renderFeature } from "./component-harness.js";
import { AppearanceSettings } from "../../../src/renderer/features/settings/appearance.js";
import { readUiSettings } from "../../../src/renderer/state/ui-settings.js";

afterEach(() => {
  cleanup(); clearFeatureQueries(); vi.restoreAllMocks();
  Reflect.deleteProperty(window, "sovereignWindow");
});
describe("Preferences failure feedback", () => {
  it("keeps a preview draft and reports native preview and persistence failures without claiming it was saved", async () => {
    createComponentApi();
    const original = readUiSettings().saved;
    const target = readUiSettings().draft.theme === "dark" ? "light" : "dark";
    const nativeTheme = vi.fn(async () => { throw new Error("Native theme preview unavailable"); });
    Object.defineProperty(window, "sovereignWindow", { configurable: true, value: { setTheme: nativeTheme } });
    renderFeature(<AppearanceSettings active={false} workspaceId={null} />);
    const trigger = screen.getByTestId("theme-select");
    expect(trigger.tagName).toBe("BUTTON");
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole("option", { name: target === "dark" ? "Dark" : "Light" }));
    await waitFor(() => expect(screen.getByText("Native theme preview unavailable")).toBeTruthy());
    expect(readUiSettings().draft.theme).toBe(target);
    expect(readUiSettings().saved).toEqual(original);
    expect(screen.getByTestId("preferences-dirty").getAttribute("data-dirty")).toBe("true");
    const storage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Preferences storage unavailable"); });
    const save = screen.getByTestId("preferences-save") as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByText("Preferences storage unavailable")).toBeTruthy());
    expect(storage).toHaveBeenCalledOnce();
    expect(screen.queryByText("Preferences saved.")).toBeNull();
    expect(readUiSettings().saved).toEqual(original);
    expect(readUiSettings().draft.theme).toBe(target);
    expect(screen.getByTestId("preferences-dirty").getAttribute("data-dirty")).toBe("true");
  });
  it("selects Workbench and Companion by their localized names while preserving the native mode values", async () => {
    createComponentApi();
    const original = readUiSettings().saved.experienceMode;
    const next = original === "full" ? "simple" : "full";
    const nativeLayout = vi.fn(async () => undefined);
    Object.defineProperty(window, "sovereignWindow", {
      configurable: true, value: { setLayoutMode: nativeLayout, setTheme: vi.fn(async () => undefined) },
    });
    renderFeature(<AppearanceSettings active={false} workspaceId={null} />);
    fireEvent.click(screen.getByRole("button", { name: /Interface mode/ }));
    expect(await screen.findByRole("option", { name: "Workbench" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Companion" })).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: next === "full" ? "Workbench" : "Companion" }));
    await waitFor(() => expect(readUiSettings().saved.experienceMode).toBe(next));
    expect(nativeLayout).toHaveBeenCalledExactlyOnceWith(next);
    await waitFor(() => expect(screen.getByRole("button", { name: /Interface mode/ }).textContent)
      .toContain(next === "full" ? "Workbench" : "Companion"));

    fireEvent.click(screen.getByTestId("locale-select"));
    fireEvent.click(await screen.findByRole("option", { name: "中文" }));
    const mode = await screen.findByRole("button", { name: /界面模式/ });
    fireEvent.click(mode);
    expect(await screen.findByRole("option", { name: "工作台" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "伴随窗口" })).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: original === "full" ? "工作台" : "伴随窗口" }));
    await waitFor(() => expect(readUiSettings().saved.experienceMode).toBe(original));
    expect(nativeLayout.mock.calls).toEqual([[next], [original]]);
    await waitFor(() => expect(screen.getByRole("button", { name: /界面模式/ }).textContent)
      .toContain(original === "full" ? "工作台" : "伴随窗口"));
  });

});
