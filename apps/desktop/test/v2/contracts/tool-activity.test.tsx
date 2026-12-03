// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { DesktopAuditReceipt } from "../../../src/shared.js";

const bridge = vi.hoisted(() => ({ getAuditReceipts: vi.fn<() => Promise<DesktopAuditReceipt[]>>() }));
vi.mock("../../../src/renderer/platform/bridge.js", () => ({ desktopApi: () => bridge }));
vi.mock("../../../src/renderer/state/store.js", () => ({ documentVisible: () => true }));
vi.mock("../../../src/renderer/state/ui-settings.js", () => ({
  readUiSettings: () => ({ saved: { refreshIntervalMs: 1_000 } }),
}));

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

it("invalidates an observation when the first external action follows an empty audit baseline", async () => {
  vi.useFakeTimers();
  const receipt = {
    id: "first-external-action",
    principalId: "chatgpt-web",
    toolName: "computer.action",
  } as DesktopAuditReceipt;
  bridge.getAuditReceipts.mockResolvedValueOnce([]).mockResolvedValue([receipt]);
  const { useToolActivity } = await import("../../../src/renderer/state/tool-activity.js");
  const onActivity = vi.fn();
  const { unmount } = renderHook(() => useToolActivity(["computer."], onActivity));
  await act(async () => { await Promise.resolve(); });
  expect(bridge.getAuditReceipts).toHaveBeenCalledTimes(1);
  expect(onActivity).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  expect(onActivity).toHaveBeenCalledExactlyOnceWith(["computer.action"]);
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  expect(onActivity).toHaveBeenCalledTimes(1);
  unmount();
});
