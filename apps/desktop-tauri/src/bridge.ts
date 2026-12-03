import { createTaskContinuationApi } from "../../desktop/src/task-continuation-api.js";
import { invoke } from "@tauri-apps/api/core";
import { installTauriWindowChrome } from "./window-chrome.js";
import { installTauriTaskWindowsBridge, isTaskWindowLabel } from "./task-windows.js";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";

import type {
  DesktopAuditReceipt,
  DesktopPendingApproval,
  DesktopApprovalOpenResult,
  DesktopConnectionCopyResult,
  DesktopGeminiConnectionConfigurationInput,
  DesktopGeminiConnectionStatus,
  DesktopDirectToolName,
  DesktopHostStartupState,
  DesktopManifestView,
  DesktopPermissionProfile,
  DesktopProjectWorkspaces,
  DesktopRendererHandoff,
  DesktopRendererUpdateStatus,
  DesktopRuntimeRollingStatus,
  DesktopResourceSnapshot,
  DesktopRunRecord,
  DesktopRunSummary,
  DesktopRuntimeState,
  DesktopTaskAttachmentCapabilities,
  DesktopTaskAttachmentBatch,
  DesktopTaskAttachmentInspection,
  DesktopTaskUserMessageWithAttachmentsInput,
  DesktopTaskDetail,
  DesktopTaskWorkspaceSnapshot,
  DesktopTaskWorkspaceSearch,
  DesktopTaskArchiveFilter,
  DesktopTaskOrganizationCommand,
  DesktopTaskOrganizationResult,
  TaskCoordinationOperatorInbox,
  DesktopSecureTunnelAutomationInput,
  DesktopSecureTunnelConfigurationInput,
  RuntimeCandidateActivationReceipt,
  RuntimeCandidateInstallReceipt,
  RuntimeCandidateUpdateStatus,
  SovereignDesktopApi,
} from "@sovereign/control-plane-contract";

type TauriUiScale = 1 | 1.1 | 1.25 | 1.5;

let requestedUiScale: TauriUiScale = 1.1;
let displayScaleListenerInstalled = false;

const currentWindow = getCurrentWindow();
const rendererPreflight = currentWindow.label.startsWith("renderer-preflight-");

function rejectDuringRendererPreflight<T>(operation: string): Promise<T> {
  return Promise.reject(
    new Error(
      `${operation} is disabled inside a renderer candidate preflight.`,
    ),
  );
}


async function control<T>(
  method: string,
  params: Readonly<Record<string, unknown>> = {},
): Promise<T> {
  return await invoke<T>(
    rendererPreflight ? "renderer_preflight_control_call" : isTaskWindowLabel(currentWindow.label) ? "task_window_control_call" : "control_call",
    { method, params },
  );
}

export async function applyTauriUiScale(scale: TauriUiScale): Promise<void> {
  requestedUiScale = scale;
  if (isTaskWindowLabel(currentWindow.label)) await invoke("task_window_set_ui_scale", { scale });
  else await getCurrentWebview().setZoom(scale);
}

function installDisplayScaleRecovery(): void {
  if (displayScaleListenerInstalled) {
    return;
  }
  displayScaleListenerInstalled = true;
  void currentWindow
    .onScaleChanged(() => {
      window.setTimeout(() => {
        void applyTauriUiScale(requestedUiScale);
      }, 0);
    })
    .catch(() => {
      displayScaleListenerInstalled = false;
    });
}

export function createTauriSovereignApi(): SovereignDesktopApi {
  return {
    ...createTaskContinuationApi((method, params) => control(method, params)),
    getState: () => control<DesktopRuntimeState>("state.get"),
    chooseWorkspace: () => control<DesktopRuntimeState>("workspace.choose"),
    readProjectWorkspaces: (projectId) => control<DesktopProjectWorkspaces>("project.workspaces.read", { projectId }),
    chooseProjectWorkspace: (projectId) => control<DesktopProjectWorkspaces>("project.workspace.choose", { projectId }),
    selectProjectWorkspace: (projectId, workspaceId) => control<DesktopProjectWorkspaces>("project.workspace.select", { projectId, workspaceId }),
    start: () => control<DesktopRuntimeState>("runtime.start"),
    stop: () => control<DesktopRuntimeState>("runtime.stop"),
    refresh: () => control<DesktopRuntimeState>("state.get"),
    getManifest: () => control<DesktopManifestView | null>("manifest.get"),
    getApprovals: () => control<readonly DesktopPendingApproval[]>("approvals.list"),
    openApproval: (requestId) => control<DesktopApprovalOpenResult>("approvals.open", { requestId }),
    onApprovalCenterRequested: (listener) => {
      let disposed = false;
      let unlisten: (() => void) | null = null;
      void listen("approval-center-requested", () => { if (!disposed) listener(); })
        .then((stop) => { if (disposed) stop(); else unlisten = stop; });
      return () => { disposed = true; unlisten?.(); };
    },
    getAuditReceipts: (limit = 100) =>
      control<readonly DesktopAuditReceipt[]>("audit.list", { limit }),
    getResourceSnapshot: () =>
      invoke<DesktopResourceSnapshot>("resource_snapshot"),
    getHostStartupState: () =>
      invoke<DesktopHostStartupState>("host_startup_state"),
    setLaunchAtLogin: (enabled: boolean) =>
      invoke<DesktopHostStartupState>("host_startup_set", { enabled }),
    getRuns: (limit = 100) =>
      control<readonly DesktopRunSummary[]>("runs.list", { limit }),
    getRun: (runId: string) => control<DesktopRunRecord>("runs.get", { runId }),
    cancelRun: (runId: string) =>
      control<DesktopRunRecord>("runs.cancel", { runId }),
    cancelElevation: (requestId, stopRunning = false, taskId) =>
      control<import("@sovereign/control-plane-contract").ElevationRequestView>("elevation.cancel", { requestId, stopRunning, ...(taskId === undefined ? {} : { taskId }) }),
    getTaskWorkspace: (offset = 0, limit = 64, archiveFilter?: DesktopTaskArchiveFilter, search?: DesktopTaskWorkspaceSearch) =>
      control<DesktopTaskWorkspaceSnapshot>("tasks.snapshot", {
        offset,
        limit,
        archiveFilter,
        query: search?.query,
        searchMode: search?.searchMode,
        cursor: search?.cursor,
      }),
    organizeTasks: (input: DesktopTaskOrganizationCommand) =>
      control<DesktopTaskOrganizationResult>("tasks.organize", input),
    getTaskDetail: (taskId: string, messageLimit = 200, beforeSequence?: number | string) =>
      control<DesktopTaskDetail>("tasks.get", { taskId, messageLimit, ...(beforeSequence === undefined ? {} : typeof beforeSequence === "string" ? { beforeCursor: beforeSequence } : { beforeSequence }) }),
    openRelatedConversation: (taskId, url) => control<void>("tool.invoke", { toolName: "tasks.related.open", input: { taskId, url } }),
    getTaskCoordinationInbox: (
      taskId: string,
      beforeSequence?: number,
      limit = 50,
    ) =>
      control<TaskCoordinationOperatorInbox>(
        "tasks.coordination.operator-inbox",
        { taskId, ...(beforeSequence === undefined ? {} : { beforeSequence }), limit },
      ),
    sendTaskUserMessage: (taskId: string, content: string) =>
      control<DesktopTaskDetail>("tasks.message.user", { taskId, content }),
    getTaskAttachmentCapabilities: () =>
      control<DesktopTaskAttachmentCapabilities>("tasks.attachments.capabilities"),
    chooseTaskAttachments: (taskId: string) =>
      control<DesktopTaskAttachmentBatch>("tasks.attachments.choose", { taskId }),
    pasteTaskAttachments: (taskId: string) =>
      control<DesktopTaskAttachmentBatch>("tasks.attachments.paste", { taskId }),
    previewTaskImage: (taskId: string, attachmentId: string, offsetBytes = 0, sourceTaskId?: string) =>
      control<import("@sovereign/control-plane-contract").TaskImagePreview>("tasks.attachments.preview-image", { taskId, attachmentId, offsetBytes, ...(sourceTaskId === undefined ? {} : { sourceTaskId }) }),
    inspectTaskAttachments: (taskId: string, attachmentIds: readonly string[], sourceTaskId?: string) =>
      control<readonly DesktopTaskAttachmentInspection[]>("tasks.attachments.inspect", { taskId, attachmentIds, ...(sourceTaskId === undefined ? {} : { sourceTaskId }) }),
    sendTaskUserMessageWithAttachments: (input: DesktopTaskUserMessageWithAttachmentsInput) =>
      control<DesktopTaskDetail>("tasks.message.user.with-attachments", { ...input }),
    listModels: () => control("model.list", {}),
    sendModelText: (model: string, text: string) => control("model.text", { model, text }),
    invokeTool: <T = unknown>(
      toolName: DesktopDirectToolName,
      input: Readonly<Record<string, unknown>>,
    ) => toolName === "tasks.get" ? control<T>("tasks.get", { ...input }) : control<T>("tool.invoke", { toolName, input }),
    copyConnectionBundle: () =>
      invoke<DesktopConnectionCopyResult>("copy_connection_bundle"),
    getGeminiConnection: () => control<DesktopGeminiConnectionStatus>("gemini.connection.read"),
    configureGeminiConnection: (input: DesktopGeminiConnectionConfigurationInput) =>
      control<DesktopGeminiConnectionStatus>("gemini.connection.configure", { input }),
    startGeminiConnection: () => control<DesktopGeminiConnectionStatus>("gemini.connection.start"),
    stopGeminiConnection: () => control<DesktopGeminiConnectionStatus>("gemini.connection.stop"),
    rotateCredentials: () => control<DesktopRuntimeState>("credential.rotate"),
    setAutoStart: (enabled: boolean) =>
      control<DesktopRuntimeState>("settings.auto-start", { enabled }),
    setUnattendedWorkspaceAccess: (enabled: boolean, workspaceId?: string) =>
      control<DesktopRuntimeState>("settings.unattended-workspace-access", {
        enabled,
        ...(workspaceId === undefined ? {} : { workspaceId }),
      }),
    setPermissionProfile: (profile: DesktopPermissionProfile, workspaceId?: string) =>
      control<DesktopRuntimeState>("permission.set", { profile, ...(workspaceId === undefined ? {} : { workspaceId }) }),
    setWebBridgeUrl: (value: string | null) =>
      control<DesktopRuntimeState>("settings.web-bridge", { value }),
    configureSecureTunnel: (input: DesktopSecureTunnelConfigurationInput) =>
      control<DesktopRuntimeState>(
        "tunnel.configure",
        input as unknown as Readonly<Record<string, unknown>>,
      ),
    setSecureTunnelAutomation: (input: DesktopSecureTunnelAutomationInput) =>
      control<DesktopRuntimeState>(
        "tunnel.automation",
        input as unknown as Readonly<Record<string, unknown>>,
      ),
    chooseSecureTunnelExecutable: () =>
      control<DesktopRuntimeState>("tunnel.executable.choose"),
    startSecureTunnel: () => control<DesktopRuntimeState>("tunnel.start"),
    stopSecureTunnel: () => control<DesktopRuntimeState>("tunnel.stop"),
    refreshSecureTunnel: () => control<DesktopRuntimeState>("tunnel.refresh"),
    getRendererUpdateStatus: () =>
      rendererPreflight
        ? rejectDuringRendererPreflight<DesktopRendererUpdateStatus>(
            "Renderer update status",
          )
        : invoke<DesktopRendererUpdateStatus>("renderer_update_status"),
    getRuntimeRollingStatus: () =>
      rendererPreflight
        ? rejectDuringRendererPreflight<DesktopRuntimeRollingStatus>(
            "Runtime rolling status",
          )
        : invoke<DesktopRuntimeRollingStatus>("runtime_rolling_status"),
    getRuntimeCandidateUpdateStatus: () =>
      rendererPreflight
        ? rejectDuringRendererPreflight<RuntimeCandidateUpdateStatus>(
            "Runtime candidate update status",
          )
        : invoke<RuntimeCandidateUpdateStatus>("runtime_candidate_update_status"),
    installRuntimeCandidateUpdate: (releaseId: string) =>
      rendererPreflight
        ? rejectDuringRendererPreflight<RuntimeCandidateInstallReceipt>(
            "Runtime candidate installation",
          )
        : invoke<RuntimeCandidateInstallReceipt>(
            "install_runtime_candidate_update",
            { releaseId },
          ),
    activateRuntimeCandidateUpdate: (releaseId: string) =>
      rendererPreflight
        ? rejectDuringRendererPreflight<RuntimeCandidateActivationReceipt>(
            "Runtime candidate activation",
          )
        : invoke<RuntimeCandidateActivationReceipt>(
            "activate_runtime_candidate_update",
            { releaseId },
          ),
    installRendererUpdate: (releaseId: string) =>
      rendererPreflight
        ? rejectDuringRendererPreflight<DesktopRendererUpdateStatus>(
            "Renderer update installation",
          )
        : invoke<DesktopRendererUpdateStatus>("renderer_update_install", {
            releaseId,
          }),
    preflightRendererUpdate: (releaseId: string) =>
      rendererPreflight
        ? rejectDuringRendererPreflight<DesktopRendererUpdateStatus>(
            "Nested renderer preflight",
          )
        : invoke<DesktopRendererUpdateStatus>("renderer_update_preflight", {
            releaseId,
          }),
    activateRendererUpdate: (
      releaseId: string,
      handoff?: DesktopRendererHandoff,
    ) =>
      rendererPreflight
        ? rejectDuringRendererPreflight<DesktopRendererUpdateStatus>(
            "Renderer activation",
          )
        : invoke<DesktopRendererUpdateStatus>("renderer_update_activate", {
            releaseId,
            handoff: handoff ?? null,
          }),
    rollbackRendererUpdate: (handoff?: DesktopRendererHandoff) =>
      rendererPreflight
        ? rejectDuringRendererPreflight<DesktopRendererUpdateStatus>(
            "Renderer rollback",
          )
        : invoke<DesktopRendererUpdateStatus>("renderer_update_rollback", {
            handoff: handoff ?? null,
          }),
    setUiScale: (scale: TauriUiScale) => applyTauriUiScale(scale),
    onStateChanged: (listener) => {
      let disposed = false;
      let unlisten: (() => void) | null = null;
      void listen<DesktopRuntimeState>("runtime-state-changed", (event) => {
        if (!disposed) {
          listener(event.payload);
        }
      }).then((resolvedUnlisten) => {
        if (disposed) {
          resolvedUnlisten();
        } else {
          unlisten = resolvedUnlisten;
        }
      });
      return () => {
        disposed = true;
        unlisten?.();
        unlisten = null;
      };
    },
  };
}

export function installTauriSovereignBridge(): void {
  Object.defineProperty(window, "sovereign", {
    value: createTauriSovereignApi(),
    configurable: false,
    enumerable: false,
    writable: false,
  });
  installDisplayScaleRecovery();
  installTauriWindowChrome();
  installTauriTaskWindowsBridge();
}
