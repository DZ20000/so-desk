import type { DesktopPermissionProfile, DesktopRuntimeState, SovereignDesktopApi } from "../../../shared.js";
import { permissionScope, samePermissionScope, type PermissionScope } from "./model.js";

export class InactiveWorkspaceError extends Error {
  constructor() { super("The selected workspace is no longer active."); this.name = "InactiveWorkspaceError"; }
}
/** Revalidate at the user action boundary, not just when the button was rendered. */
export async function requirePermissionScope(api: SovereignDesktopApi, expected: PermissionScope): Promise<DesktopRuntimeState> {
  const current = await api.getState();
  if (!samePermissionScope(permissionScope(current, expected.workspaceId), expected)) throw new InactiveWorkspaceError();
  return current;
}
export async function applyPermission(api: SovereignDesktopApi, scope: PermissionScope, profile: DesktopPermissionProfile): Promise<DesktopRuntimeState> {
  await requirePermissionScope(api, scope);
  return api.setPermissionProfile(profile, scope.workspaceId ?? undefined);
}
export async function applyWorkspaceRestore(api: SovereignDesktopApi, scope: PermissionScope, enabled: boolean): Promise<DesktopRuntimeState> {
  await requirePermissionScope(api, scope);
  return api.setUnattendedWorkspaceAccess(enabled, scope.workspaceId ?? undefined);
}
/** Explicit setup only: each subsequent step revalidates the original directory. */
export async function enableUnattendedHost(api: SovereignDesktopApi, scope: PermissionScope): Promise<DesktopRuntimeState> {
  await requirePermissionScope(api, scope);
  const startup = await api.setLaunchAtLogin(true);
  if (!startup.supported || !startup.enabled) return api.getState();
  await requirePermissionScope(api, scope);
  let state = await api.setAutoStart(true);
  if (!samePermissionScope(permissionScope(state, scope.workspaceId), scope)) throw new InactiveWorkspaceError();
  if (!state.autoStart) return state;
  if (state.phase !== "running" && state.phase !== "starting") {
    state = await api.start();
    if (!samePermissionScope(permissionScope(state, scope.workspaceId), scope)) throw new InactiveWorkspaceError();
  }
  state = await applyWorkspaceRestore(api, scope, true);
  if (!samePermissionScope(permissionScope(state, scope.workspaceId), scope)) throw new InactiveWorkspaceError();
  if (permissionScope(state, scope.workspaceId)?.unattended !== true) return state;
  const gemini = await api.getGeminiConnection();
  await requirePermissionScope(api, scope);
  if (gemini.configuration === null && state.secureTunnel.tunnelId !== null) {
    state = await api.setSecureTunnelAutomation({ autoStart: true, autoReconnect: true });
  }
  return state;
}
