// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { act, cleanup, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readUiSettings, setExperienceMode, UI_SETTINGS_KEY, useUiSettings } from "../../../src/renderer/state/ui-settings.js";
import { SettingsFeedbackBar, useSettingAction } from "../../../src/renderer/features/settings/feedback.js";
import { renderFeature, createComponentApi, clearFeatureQueries } from "./component-harness.js";
import { deferred } from "../tasks-domain/fixtures.js";

function Preview() {
  const state = useUiSettings();
  return <output data-testid="layout-preview" data-mode={state.layoutPreview ?? state.saved.experienceMode} />;
}
beforeEach(async () => {
  createComponentApi();
  Object.defineProperty(window, "sovereignWindow", { configurable: true, value: {
    setLayoutMode: vi.fn(async () => undefined), setTheme: vi.fn(async () => undefined),
  } });
  await act(async () => { await setExperienceMode("full"); });
});
afterEach(() => { cleanup(); clearFeatureQueries(); vi.useRealTimers(); });

describe("layout transition ordering and rollback", () => {
  it("commits the destination view before native resize and persists only after native success", async () => {
    renderFeature(<Preview />);
    const native = deferred<void>();
    const resize = vi.fn(() => {
      expect(screen.getByTestId("layout-preview").getAttribute("data-mode")).toBe("simple");
      expect(document.documentElement.dataset.uiMode).toBe("simple");
      expect(readUiSettings().saved.experienceMode).toBe("full");
      expect(JSON.parse(localStorage.getItem(UI_SETTINGS_KEY)!).experienceMode).toBe("full");
      return native.promise;
    });
    Object.defineProperty(window, "sovereignWindow", { configurable: true, value: { setLayoutMode: resize, setTheme: vi.fn(async () => undefined) } });
    let transition!: Promise<void>;
    act(() => { transition = setExperienceMode("simple"); });
    await waitFor(() => expect(resize).toHaveBeenCalledWith("simple"));
    await act(async () => { native.resolve(); await transition; });
    expect(readUiSettings().saved.experienceMode).toBe("simple");
    expect(readUiSettings().layoutPreview).toBeUndefined();
    expect(JSON.parse(localStorage.getItem(UI_SETTINGS_KEY)!).experienceMode).toBe("simple");
  });
  it("applies the native layout when saving a reset draft changes the mode", async () => {
    const hook = renderHook(() => useUiSettings());
    const resize = vi.fn(async () => undefined);
    Object.defineProperty(window, "sovereignWindow", { configurable: true, value: { setLayoutMode: resize, setTheme: vi.fn(async () => undefined) } });
    await act(async () => { await hook.result.current.resetToDefaults(); });
    expect(hook.result.current.draft.experienceMode).toBe("simple");
    expect(readUiSettings().saved.experienceMode).toBe("full");
    expect(document.documentElement.dataset.uiMode).toBe("full");
    expect(resize).not.toHaveBeenCalled();
    await act(async () => { await hook.result.current.save(); });
    expect(resize).toHaveBeenCalledWith("simple");
    expect(readUiSettings().saved.experienceMode).toBe("simple");
    expect(document.documentElement.dataset.uiMode).toBe("simple");
    expect(JSON.parse(localStorage.getItem(UI_SETTINGS_KEY)!).experienceMode).toBe("simple");
  });
  it("keeps the staged layout through theme preview and queues a revert until native completion", async () => {
    const hook = renderHook(() => useUiSettings());
    renderFeature(<Preview />);
    const native = deferred<void>();
    const resize = vi.fn(() => native.promise);
    Object.defineProperty(window, "sovereignWindow", { configurable: true, value: { setLayoutMode: resize, setTheme: vi.fn(async () => undefined) } });
    let transition!: Promise<void>;
    act(() => { transition = setExperienceMode("simple"); });
    await waitFor(() => expect(resize).toHaveBeenCalledWith("simple"));
    await act(async () => { await hook.result.current.patchDraft({ theme: "dark" }); });
    expect(readUiSettings().layoutPreview).toBe("simple");
    expect(document.documentElement.dataset.uiMode).toBe("simple");
    let reverted = false;
    let revert!: Promise<void>;
    act(() => { revert = hook.result.current.revert().then(() => { reverted = true; }); });
    await act(async () => {});
    expect(reverted).toBe(false);
    expect(screen.getByTestId("layout-preview").getAttribute("data-mode")).toBe("simple");
    await act(async () => { native.resolve(); await transition; await revert; });
    expect(reverted).toBe(true);
    expect(readUiSettings().saved.experienceMode).toBe("simple");
    expect(readUiSettings().draft).toEqual(readUiSettings().saved);
    expect(document.documentElement.dataset.uiMode).toBe("simple");
  });
  it("restores the previous renderer layout if the native resize is rejected", async () => {
    renderFeature(<Preview />);
    const native = deferred<void>();
    const resize = vi.fn(() => native.promise);
    Object.defineProperty(window, "sovereignWindow", { configurable: true, value: { setLayoutMode: resize, setTheme: vi.fn(async () => undefined) } });
    let transition!: Promise<void>;
    act(() => { transition = setExperienceMode("simple"); });
    const result = transition.catch(error => error);
    await waitFor(() => expect(screen.getByTestId("layout-preview").getAttribute("data-mode")).toBe("simple"));
    await act(async () => { native.reject(new Error("native resize unavailable")); await result; });
    expect(screen.getByTestId("layout-preview").getAttribute("data-mode")).toBe("full");
    expect(readUiSettings().saved.experienceMode).toBe("full");
    expect(document.documentElement.dataset.uiMode).toBe("full");
    expect(readUiSettings().layoutPreview).toBeUndefined();
    expect(JSON.parse(localStorage.getItem(UI_SETTINGS_KEY)!).experienceMode).toBe("full");
  });
});

function FeedbackProbe({ actionKey, fail = false }: { actionKey: string; fail?: boolean }) {
  const action = useSettingAction(actionKey);
  return <><button onClick={() => { void action.run(async () => { if (fail) throw new Error("rejected"); return "Saved preferences"; }); }}>Save</button>
    <SettingsFeedbackBar active feedback={action.feedback} /></>;
}
describe("settings feedback lifetime", () => {
  it("expires success feedback without a persistent overlay", async () => {
    vi.useFakeTimers(); renderFeature(<FeedbackProbe actionKey="layout-feedback-success" />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
    const message = screen.getByText("Saved preferences");
    expect(message.className).toContain("settings-feedback-success");
    expect(message.querySelector(".sv-infobar")).toBeNull();
    act(() => { vi.advanceTimersByTime(4000); });
    expect(screen.queryByText("Saved preferences")).toBeNull();
  });
  it("keeps failure feedback available until the next action", async () => {
    vi.useFakeTimers(); renderFeature(<FeedbackProbe actionKey="layout-feedback-error" fail />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
    expect(screen.getByRole("alert")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(8000); });
    expect(screen.getByRole("alert")).toBeTruthy();
  });
});
