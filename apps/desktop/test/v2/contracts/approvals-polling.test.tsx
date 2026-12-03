// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClientProvider, focusManager } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  return { getApprovals: vi.fn(async () => []) };
});
vi.mock("../../../src/renderer/platform/bridge.js", () => ({ desktopApi: () => api }));
vi.mock("../../../src/renderer/state/ui-settings.js", () => ({
  useUiSettings: () => ({ saved: { refreshIntervalMs: 1000 } }),
}));
import { queryClient } from "../../../src/renderer/state/query.js";
import { usePendingApprovals } from "../../../src/renderer/state/approvals.js";

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
beforeEach(() => { vi.useFakeTimers(); focusManager.setFocused(true); api.getApprovals.mockClear(); });
afterEach(() => { cleanup(); queryClient.clear(); focusManager.setFocused(undefined); vi.clearAllTimers(); vi.useRealTimers(); });

it("does not read or poll for an inactive retained page, and stops polling again on navigation away", async () => {
  const view = renderHook(({ active }) => usePendingApprovals({ active, owner: true }), { wrapper, initialProps: { active: false } });
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(api.getApprovals).not.toHaveBeenCalled();
  expect(view.result.current.approvals).toBeNull();
  view.rerender({ active: true });
  await act(async () => { await vi.advanceTimersByTimeAsync(10); });
  expect(api.getApprovals).toHaveBeenCalledTimes(1);
  expect(focusManager.isFocused()).toBe(true);
  expect(view.result.current.available).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(api.getApprovals).toHaveBeenCalledTimes(2);
  expect(view.result.current.available).toBe(true);
  view.rerender({ active: false });
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(api.getApprovals).toHaveBeenCalledTimes(2);
  expect(view.result.current.approvals).toEqual([]);
});

it("lets a non-owner reader observe approval data without starting another poll timer", async () => {
  const view = renderHook(() => usePendingApprovals(), { wrapper });
  await act(async () => { await vi.advanceTimersByTimeAsync(10); });
  expect(api.getApprovals).toHaveBeenCalledTimes(1);
  expect(view.result.current.available).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(api.getApprovals).toHaveBeenCalledTimes(1);
});
