// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../../../src/renderer/i18n/index.js", () => ({ activateLocale: vi.fn() }));
vi.mock("../../../src/renderer/platform/bridge.js", () => ({
  desktopApi: () => ({ setUiScale: vi.fn().mockResolvedValue(undefined) }),
  windowChrome: () => ({
    setTheme: vi.fn().mockResolvedValue(undefined),
    setLayoutMode: vi.fn().mockResolvedValue(undefined),
  }),
}));

afterEach(() => { vi.restoreAllMocks(); });

it("retains an unsaved preview and reports a failed preference write, then permits a successful retry", async () => {
  window.localStorage.clear();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
  const settings = await import("../../../src/renderer/state/ui-settings.js");
  const { result, unmount } = renderHook(() => settings.useUiSettings());
  const original = { ...result.current.saved };
  const nextTheme = original.theme === "dark" ? "light" : "dark";
  await act(async () => { await result.current.patchDraft({ theme: nextTheme }); });
  const failure = new DOMException("Preference storage is unavailable.", "QuotaExceededError");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw failure; });
  let error: unknown;
  await act(async () => {
    try { await result.current.save(); } catch (caught) { error = caught; }
  });
  expect(error).toBe(failure);
  expect(result.current.saved).toEqual(original);
  expect(result.current.draft.theme).toBe(nextTheme);
  expect(result.current.dirty).toBe(true);
  expect(document.documentElement.dataset.theme).toBe(nextTheme);
  write.mockRestore();
  await act(() => result.current.save());
  expect(result.current.dirty).toBe(false);
  expect(JSON.parse(window.localStorage.getItem(settings.UI_SETTINGS_KEY) ?? "{}").theme).toBe(nextTheme);
  unmount();
});
