// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  saved: { experienceMode: "full", startupView: "overview" },
  navigationType: "navigate",
  changeMode: vi.fn(),
}));
vi.mock("../../../src/renderer/state/ui-settings.js", () => ({
  readUiSettings: () => ({ saved: state.saved }), setExperienceMode: state.changeMode,
}));
import { startRouter, readRoute } from "../../../src/renderer/state/router.js";
beforeEach(() => {
  window.localStorage.clear();
  state.saved.experienceMode = "full"; state.saved.startupView = "overview";
  state.navigationType = "navigate"; state.changeMode.mockReset();
  Object.defineProperty(performance, "getEntriesByType", { configurable: true,
    value: () => [{ type: state.navigationType }] });
});
it.each([
  ["cold launch shows connections by default", "navigate", "overview", "tasks", "full", "overview"],
  ["reload keeps the current view", "reload", "overview", "python", "full", "python"],
  ["cold launch uses the selected preference", "navigate", "tasks", "python", "full", "tasks"],
  ["last-view preference restores a valid destination", "navigate", "last", "browser", "full", "browser"],
  ["Simple never cold-starts a hidden developer page", "reload", "last", "python", "simple", "overview"],
  ["invalid persisted values fall back to Overview", "navigate", "last", "invalid", "full", "overview"],
  ["the old Agent destination migrates to Overview", "reload", "last", "agent", "full", "overview"],
  ["the old Runs destination migrates into Tasks", "reload", "last", "runs", "full", "tasks"],
])("%s", (_label, type, startup, last, mode, expected) => {
  state.navigationType = type; state.saved.startupView = startup; state.saved.experienceMode = mode;
  window.localStorage.setItem("sovereign.ui.last-view.v1", last);
  startRouter(null);
  expect(readRoute().id).toBe(expected);
  expect(state.changeMode).not.toHaveBeenCalled();
});
