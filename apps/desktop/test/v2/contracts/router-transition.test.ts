// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

const layout = vi.hoisted(() => ({
  setExperienceMode: vi.fn<() => Promise<void>>(),
  notify: vi.fn(),
}));
vi.mock("../../../src/renderer/state/ui-settings.js", () => ({
  readUiSettings: () => ({ saved: { experienceMode: "simple" } }),
  setExperienceMode: layout.setExperienceMode,
}));
vi.mock("../../../src/renderer/state/notify.js", () => ({ notify: layout.notify }));

afterEach(() => { vi.clearAllMocks(); });

it("shows a failure when an advanced-page navigation cannot expand the native companion window", async () => {
  layout.setExperienceMode.mockRejectedValueOnce(new Error("Native layout request failed"));
  const { intents } = await import("../../../src/renderer/state/router.js");
  intents.openSettings("security");
  await Promise.resolve();
  await Promise.resolve();
  expect(layout.setExperienceMode).toHaveBeenCalledExactlyOnceWith("full");
  expect(layout.notify).toHaveBeenCalledWith(expect.objectContaining({
    tone: "error",
    message: expect.any(String),
  }));
});
