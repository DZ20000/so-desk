import type { ReactNode } from "react";
import { vi } from "vitest";
import { I18nProvider } from "@lingui/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import type { DesktopGeminiConnectionConfigurationInput, DesktopGeminiConnectionStatus, DesktopRuntimeState, DesktopSecureTunnelConfigurationInput } from "../../../src/shared.js";
vi.hoisted(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: () => ({
    matches: false, media: "", addEventListener() {}, removeEventListener() {},
  }) });
  if (typeof ResizeObserver === "undefined") Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class {
    observe() {} unobserve() {} disconnect() {}
  } });
});
import { queryClient } from "../../../src/renderer/state/query.js";
import { geminiStatusKey } from "../../../src/renderer/features/connections/actions.js";
import { acceptRuntimeState } from "../../../src/renderer/state/runtime-state.js";
import { activateLocale, i18n } from "../../../src/renderer/i18n/index.js";
import { intents } from "../../../src/renderer/state/router.js";

export const configuredGemini = (): DesktopGeminiConnectionStatus => ({
  phase: "saved", configuration: { publicMcpUrl: "https://gateway.example/mcp",
    oauthDiscoveryUrl: "https://identity.example/.well-known/openid-configuration",
    introspectionUrl: "https://identity.example/introspect", clientId: "desktop-client", loopbackPort: 18410 },
  hasOwnerSubject: true, hasIntrospectionAuthorization: true, listenEndpoint: null, lastError: null,
});
export function runtimeFixture(): DesktopRuntimeState {
  return {
    phase: "running", runtimeVersion: "test", workspaceRoot: "C:/Projects/demo", endpoint: "http://127.0.0.1:18400/mcp",
    activeDesktopWorkspace: { projectId: "demo-project", id: "demo-workspace", root: "C:/Projects/demo",
      permissionProfile: "observe", rememberedPermissionProfile: "observe", unattendedWorkspaceAccess: false },
    manifestDigest: "test-manifest", toolCount: 3, sessionCount: 0, capabilities: ["files.read"], tokenStorage: "main-process-memory",
    credentialGeneration: 1, autoStart: false, unattendedWorkspaceAccess: false, permissionProfile: "observe",
    rememberedPermissionProfile: "observe", activeToolActivities: [], webBridgeUrl: null, errorMessage: null,
    secureTunnel: { phase: "stopped", clientAvailable: true, executablePath: "C:/Tools/connector.exe", executableSha256: "a".repeat(64),
      executableTrusted: true, tunnelId: "tunnel_" + "a".repeat(32), processId: null, hasRuntimeApiKey: true,
      runtimeApiKeyStorage: "windows-protected", controlPlaneProxyConfigured: false, controlPlaneProxyDisplay: null,
      controlPlaneProxyStorage: "none", controlPlaneBackupProxyConfigured: false, controlPlaneBackupProxyDisplay: null,
      controlPlaneBackupProxyStorage: "none", controlPlaneDirectFallbackEnabled: false,
      controlPlaneRouting: { schemaVersion: "scr.control-plane-routing/v1", enabled: false, lifecycle: "stopped",
        routeOrder: [], activeRoute: null, activeRouteDisplay: null, switchCount: 0, lastSwitchAt: null, circuitReason: null,
        routes: { primary: { configured: false, display: "", status: "disabled" },
          backup: { configured: false, display: "", status: "disabled" }, direct: { configured: true, display: "", status: "untested" } } },
      autoStart: false, autoReconnect: false, desiredRunning: false, reconnectAttempt: 0, nextReconnectAt: null,
      lastReadyAt: null, healthUrl: null, errorMessage: null, failureDiagnostic: null, logTail: "" },
  };
}
export function createConnectionApi() {
  let current = runtimeFixture(); let gemini = configuredGemini();
  const api = {
    getState: vi.fn(async () => current), getGeminiConnection: vi.fn(async () => gemini),
    configureGeminiConnection: vi.fn(async (input: DesktopGeminiConnectionConfigurationInput) => {
      const { ownerSubject, introspectionAuthorization, ...configuration } = input;
      gemini = { ...gemini, configuration,
        hasOwnerSubject: ownerSubject.action === "keep" ? gemini.hasOwnerSubject : ownerSubject.action === "replace",
        hasIntrospectionAuthorization: introspectionAuthorization.action === "keep" ? gemini.hasIntrospectionAuthorization : introspectionAuthorization.action === "replace" };
      return gemini;
    }),
    startGeminiConnection: vi.fn(async () => { gemini = { ...gemini, phase: "listening", listenEndpoint: "http://127.0.0.1:18410/mcp" }; return gemini; }),
    stopGeminiConnection: vi.fn(async () => { gemini = { ...gemini, phase: "saved", listenEndpoint: null }; return gemini; }),
    configureSecureTunnel: vi.fn(async (input: DesktopSecureTunnelConfigurationInput) => {
      current = { ...current, secureTunnel: { ...current.secureTunnel, tunnelId: input.tunnelId,
        hasRuntimeApiKey: input.clearRuntimeApiKey ? false : input.runtimeApiKey ? true : current.secureTunnel.hasRuntimeApiKey } };
      return current;
    }),
    startSecureTunnel: vi.fn(async () => { current = { ...current, secureTunnel: { ...current.secureTunnel, desiredRunning: true, phase: "ready" } }; return current; }),
    stopSecureTunnel: vi.fn(async () => { current = { ...current, secureTunnel: { ...current.secureTunnel, desiredRunning: false, phase: "stopped" } }; return current; }),
    refreshSecureTunnel: vi.fn(async () => current), chooseSecureTunnelExecutable: vi.fn(async () => current),
    setWebBridgeUrl: vi.fn(async (url: string | null) => { current = { ...current, webBridgeUrl: url }; return current; }),
    chooseWorkspace: vi.fn(async () => current), start: vi.fn(async () => current), stop: vi.fn(async () => current), refresh: vi.fn(async () => current),
    copyConnectionBundle: vi.fn(async () => ({ schemaVersion: "scr.connection/v1" as const, endpoint: current.endpoint!, target: "local" as const,
      copiedAt: "2026-01-01T00:00:00Z", clipboardClearsAt: "2026-01-01T00:01:00Z" })),
  };
  Object.defineProperty(window, "sovereign", { configurable: true, value: api });
  activateLocale("en"); acceptRuntimeState(current); queryClient.setQueryData(geminiStatusKey(), gemini);
  return {
    api, state: () => current, gemini: () => gemini,
    changeState(patch: Partial<DesktopRuntimeState>) { act(() => { current = { ...current, ...patch }; acceptRuntimeState(current); }); },
    changeGemini(patch: Partial<DesktopGeminiConnectionStatus>) { act(() => { gemini = { ...gemini, ...patch }; queryClient.setQueryData(geminiStatusKey(), gemini); }); },
  };
}
export function renderConnections(node: ReactNode) {
  return render(node, { wrapper: ({ children }) => <QueryClientProvider client={queryClient}><I18nProvider i18n={i18n}>{children}</I18nProvider></QueryClientProvider> });
}
export function clearConnections() { intents.closeConnection(); queryClient.clear(); }
export function deferred<T>() {
  let resolve!: (value: T) => void; let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
