import { describe, expect, it, vi } from "vitest";
import type { DesktopRuntimeState, SovereignDesktopApi } from "../../../src/shared.js";
import { applyPermission, applyWorkspaceRestore, enableUnattendedHost, InactiveWorkspaceError } from "../../../src/renderer/features/settings/actions.js";
import { permissionScope } from "../../../src/renderer/features/settings/model.js";

function state(overrides: Partial<DesktopRuntimeState> = {}): DesktopRuntimeState {
  return {
    phase: "running", workspaceRoot: "C:/Projects/default", permissionProfile: "observe", rememberedPermissionProfile: "observe",
    unattendedWorkspaceAccess: false, autoStart: false,
    activeDesktopWorkspace: { id: "workspace-a", projectId: "project-a", root: "C:/Projects/project-a",
      permissionProfile: "observe", rememberedPermissionProfile: "observe", unattendedWorkspaceAccess: false },
    secureTunnel: { tunnelId: null },
    ...overrides,
  } as DesktopRuntimeState;
}
function apiFor(current: DesktopRuntimeState) {
  return {
    getState: vi.fn(async () => current),
    setPermissionProfile: vi.fn(async () => current),
    setUnattendedWorkspaceAccess: vi.fn(async () => current),
    setLaunchAtLogin: vi.fn(async () => ({ supported: true, enabled: true })),
    setAutoStart: vi.fn(async () => ({ ...current, autoStart: true })),
    start: vi.fn(async () => current),
    getGeminiConnection: vi.fn(async () => ({ configuration: null, phase: "unconfigured" })),
    setSecureTunnelAutomation: vi.fn(async () => current),
  };
}
const castApi = (api: ReturnType<typeof apiFor>) => api as unknown as SovereignDesktopApi;

describe("permission operation scope", () => {
  it("does not fall back to the default folder when a task's explicit workspace went inactive", async () => {
    const expected = permissionScope(state(), "workspace-a")!;
    const api = apiFor(state({ activeDesktopWorkspace: null }));
    await expect(applyPermission(castApi(api), expected, "consequential")).rejects.toBeInstanceOf(InactiveWorkspaceError);
    expect(api.setPermissionProfile).not.toHaveBeenCalled();
    expect(permissionScope(state({ activeDesktopWorkspace: null }), "workspace-a")).toBeNull();
  });
  it("also refuses a same-ID directory replacement", async () => {
    const expected = permissionScope(state(), "workspace-a")!;
    const current = state();
    const api = apiFor(state({ activeDesktopWorkspace: { ...current.activeDesktopWorkspace!, root: "C:/Projects/replacement" } }));
    await expect(applyPermission(castApi(api), expected, "bypass")).rejects.toBeInstanceOf(InactiveWorkspaceError);
    expect(api.setPermissionProfile).not.toHaveBeenCalled();
  });
  it("targets the exact workspace ID for permission and startup restore, never undefined", async () => {
    const current = state(); const api = apiFor(current); const expected = permissionScope(current, "workspace-a")!;
    await applyPermission(castApi(api), expected, "workspace");
    await applyWorkspaceRestore(castApi(api), expected, true);
    expect(api.setPermissionProfile).toHaveBeenCalledExactlyOnceWith("workspace", "workspace-a");
    expect(api.setUnattendedWorkspaceAccess).toHaveBeenCalledExactlyOnceWith(true, "workspace-a");
  });
  it("revalidates the default folder before an unscoped write", async () => {
    const api = apiFor(state({ workspaceRoot: "C:/Projects/new-default" }));
    await expect(applyPermission(castApi(api), permissionScope(state(), null)!, "bypass")).rejects.toBeInstanceOf(InactiveWorkspaceError);
    expect(api.setPermissionProfile).not.toHaveBeenCalled();
  });
  it("returns the actual cancelled response without fabricating a successful permission", async () => {
    const current = state(); const api = apiFor(current);
    const result = await applyPermission(castApi(api), permissionScope(current, "workspace-a")!, "bypass");
    expect(result).toBe(current);
    expect(result.activeDesktopWorkspace?.permissionProfile).toBe("observe");
  });
});

describe("explicit unattended setup", () => {
  it("stops after a cancelled login-startup change", async () => {
    const current = state(); const api = apiFor(current);
    api.setLaunchAtLogin.mockResolvedValue({ supported: true, enabled: false });
    await enableUnattendedHost(castApi(api), permissionScope(current, "workspace-a")!);
    expect(api.setAutoStart).not.toHaveBeenCalled();
    expect(api.start).not.toHaveBeenCalled();
    expect(api.setUnattendedWorkspaceAccess).not.toHaveBeenCalled();
  });
  it("does not continue starting or restoring when the workspace changed during the preceding write", async () => {
    const current = state({ phase: "stopped" }); const api = apiFor(current);
    api.setAutoStart.mockResolvedValue(state({ phase: "stopped", autoStart: true, activeDesktopWorkspace: null }));
    await expect(enableUnattendedHost(castApi(api), permissionScope(current, "workspace-a")!)).rejects.toBeInstanceOf(InactiveWorkspaceError);
    expect(api.start).not.toHaveBeenCalled();
    expect(api.setUnattendedWorkspaceAccess).not.toHaveBeenCalled();
    expect(api.setSecureTunnelAutomation).not.toHaveBeenCalled();
  });
  it("does not retry a rejected permission write", async () => {
    const current = state(); const api = apiFor(current);
    api.setPermissionProfile.mockRejectedValue(new Error("connection lost after request"));
    await expect(applyPermission(castApi(api), permissionScope(current, "workspace-a")!, "workspace")).rejects.toThrow("connection lost");
    expect(api.setPermissionProfile).toHaveBeenCalledTimes(1);
  });
});
