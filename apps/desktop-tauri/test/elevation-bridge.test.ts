import { beforeEach, expect, it, vi } from "vitest";
const mocked = vi.hoisted(() => ({ invoke: vi.fn(), window: { label: "main" } }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocked.invoke }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => mocked.window }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
beforeEach(() => { vi.resetModules(); mocked.invoke.mockReset(); mocked.window.label = "main"; });

it.each(["main", "task-fixture"] as const)("forwards only the exact Task-bound revoke request from %s", async label => {
  mocked.window.label = label;
  const { createTauriSovereignApi } = await import("../src/bridge.js");
  const result = { id: "request-fixture", taskId: "task-fixture", phase: "revoking" };
  mocked.invoke.mockResolvedValue(result);
  await expect(createTauriSovereignApi().cancelElevation!("request-fixture", true, "task-fixture")).resolves.toBe(result);
  expect(mocked.invoke).toHaveBeenCalledExactlyOnceWith("control_call", {
    method: "elevation.cancel", params: { requestId: "request-fixture", stopRunning: true, taskId: "task-fixture" },
  });
});

it("preserves a native uncertain result as a rejection and does not retry or approve", async () => {
  const { createTauriSovereignApi } = await import("../src/bridge.js");
  mocked.invoke.mockRejectedValue(new Error("Native result not confirmed"));
  await expect(createTauriSovereignApi().cancelElevation!("request-fixture", false, "task-fixture")).rejects.toThrow("Native result not confirmed");
  expect(mocked.invoke).toHaveBeenCalledOnce();
});
