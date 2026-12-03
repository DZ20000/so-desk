import type { ReactNode } from "react";
import { runtimeFixture } from "../connections/component-harness.js";
import { vi } from "vitest";
import { I18nProvider } from "@lingui/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, act } from "@testing-library/react";
import type { DesktopAuditReceipt, DesktopPendingApproval, DesktopPermissionProfile, DesktopRuntimeState } from "../../../src/shared.js";

vi.hoisted(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: () => ({
    matches: false, media: "", addEventListener() {}, removeEventListener() {},
  }) });
  if (typeof ResizeObserver === "undefined") {
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class {
      observe() {} unobserve() {} disconnect() {}
    } });
  }
});
import { queryClient } from "../../../src/renderer/state/query.js";
import { acceptRuntimeState } from "../../../src/renderer/state/runtime-state.js";
import { activateLocale, i18n } from "../../../src/renderer/i18n/index.js";

let fixtureNumber = 0;
export function createComponentApi(input: { approvals?: readonly DesktopPendingApproval[]; receipts?: readonly DesktopAuditReceipt[] } = {}) {
  const suffix = String(++fixtureNumber);
  let current: DesktopRuntimeState = {
    ...runtimeFixture(),
    phase: "running", runtimeVersion: "test", endpoint: "http://127.0.0.1:10000/mcp",
    workspaceRoot: "C:/Projects/test-" + suffix, activeDesktopWorkspace: {
      id: "workspace-" + suffix, projectId: "project-" + suffix, root: "C:/Projects/test-" + suffix,
      permissionProfile: "observe", rememberedPermissionProfile: "observe", unattendedWorkspaceAccess: false,
    }, permissionProfile: "observe", rememberedPermissionProfile: "observe", unattendedWorkspaceAccess: false,
    autoStart: false, credentialGeneration: 1, capabilities: ["files.read"], activeToolActivities: [],
    toolCount: 1, sessionCount: 1,
  };
  const api = {
    getState: vi.fn(async () => current),
    getManifest: vi.fn(async () => null),
    getApprovals: vi.fn(async () => input.approvals ?? []),
    getAuditReceipts: vi.fn(async (_limit?: number) => input.receipts ?? []),
    openApproval: vi.fn(async (_id: string) => "queued" as "opened" | "queued" | "unavailable"),
    setPermissionProfile: vi.fn(async (profile: DesktopPermissionProfile, workspaceId?: string) => {
      const active = current.activeDesktopWorkspace;
      if (active != null && active.id === workspaceId) current = { ...current, activeDesktopWorkspace: { ...active, permissionProfile: profile } };
      return current;
    }),
    setUnattendedWorkspaceAccess: vi.fn(async () => current),
    chooseWorkspace: vi.fn(async () => current),
    readProjectWorkspaces: vi.fn(async (projectId: string) => ({ projectId, selectedWorkspaceId: current.activeDesktopWorkspace?.id ?? null,
      activeWorkspaceId: current.activeDesktopWorkspace?.id ?? null, workspaces: current.activeDesktopWorkspace ? [current.activeDesktopWorkspace] : [] })),
    chooseProjectWorkspace: vi.fn(),
    selectProjectWorkspace: vi.fn(),
    rotateCredentials: vi.fn(async () => current),
  };
  Object.defineProperty(window, "sovereign", { configurable: true, value: api });
  acceptRuntimeState(current); activateLocale("en");
  return { api, state: () => current, change(patch: Partial<DesktopRuntimeState>) { act(() => { current = { ...current, ...patch }; acceptRuntimeState(current); }); } };
}
export function renderFeature(node: ReactNode) {
  return render(node, { wrapper: ({ children }) => <QueryClientProvider client={queryClient}><I18nProvider i18n={i18n}>{children}</I18nProvider></QueryClientProvider> });
}
export function clearFeatureQueries() { queryClient.clear(); }
