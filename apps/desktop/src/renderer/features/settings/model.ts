import type { DesktopPermissionLevel, DesktopPermissionProfile, DesktopRendererUpdateStatus, DesktopRuntimeState, RuntimeCandidateUpdateStatus } from "../../../shared.js";

export interface PermissionScope {
  readonly workspaceId: string | null;
  readonly root: string;
  readonly projectId: string | null;
  readonly profile: DesktopPermissionProfile;
  readonly rememberedProfile: DesktopPermissionLevel;
  readonly unattended: boolean;
}
/** An explicit scope that disappeared must never become the default workspace. */
export function permissionScope(state: DesktopRuntimeState | null, workspaceId: string | null): PermissionScope | null {
  if (state === null) return null;
  if (workspaceId !== null) {
    const active = state.activeDesktopWorkspace;
    return active?.id === workspaceId ? { workspaceId, root: active.root, projectId: active.projectId,
      profile: active.permissionProfile, rememberedProfile: active.rememberedPermissionProfile,
      unattended: active.unattendedWorkspaceAccess } : null;
  }
  return state.workspaceRoot === null ? null : { workspaceId: null, root: state.workspaceRoot, projectId: null,
    profile: state.permissionProfile, rememberedProfile: state.rememberedPermissionProfile, unattended: state.unattendedWorkspaceAccess };
}
export function samePermissionScope(a: PermissionScope | null, b: PermissionScope | null): boolean {
  return a !== null && b !== null && a.workspaceId === b.workspaceId && a.root === b.root && a.projectId === b.projectId;
}
export function capabilityAuthority(capability: string): DesktopPermissionLevel {
  if (capability.includes("destructive") || ["terminal.run", "python.run", "browser.control", "computer.control", "workflow.run"].includes(capability)) return "consequential";
  return capability.endsWith(".write") || capability.endsWith(".cancel") || capability === "validation.run" ? "workspace" : "observe";
}
export function permissionLevel(profile: DesktopPermissionProfile): "L1" | "L2" | "L3" | "L4" {
  return profile === "observe" ? "L1" : profile === "workspace" ? "L2" : profile === "consequential" ? "L3" : "L4";
}
export function rendererCandidateIds(status: DesktopRendererUpdateStatus): readonly string[] {
  return [...new Set([...status.inboxReleaseIds, ...status.installedReleases.map(x => x.releaseId)])].sort();
}
export function rendererActions(status: DesktopRendererUpdateStatus | undefined, releaseId: string) {
  const available = status !== undefined && status.enabled && status.pendingActivation === null && releaseId !== "";
  const installed = status?.installedReleases.some(x => x.releaseId === releaseId) === true;
  return {
    install: available && !installed && status.inboxReleaseIds.includes(releaseId),
    preflight: available && installed,
    activate: available && installed && status.preflightedReleaseIds.includes(releaseId) && status.activeRelease?.releaseId !== releaseId,
    rollback: status !== undefined && status.pendingActivation === null && !status.builtInActive &&
      (status.lastKnownGoodRelease === null || status.lastKnownGoodRelease.releaseId !== status.activeRelease?.releaseId),
  };
}
export function runtimeCandidateIds(status: RuntimeCandidateUpdateStatus): readonly string[] {
  return [...new Set([...status.inboxReleaseIds, ...status.installedReleaseIds])].sort();
}
export function runtimeActions(status: RuntimeCandidateUpdateStatus | undefined, releaseId: string) {
  const available = status !== undefined && status.enabled && !status.busy && releaseId !== "";
  const installed = status?.installedReleaseIds.includes(releaseId) === true;
  return { install: available && !installed && status.inboxReleaseIds.includes(releaseId),
    activate: available && installed && status.activeReleaseId !== releaseId };
}
