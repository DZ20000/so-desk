import type { NativeConversationContinuationProvider } from "@sovereign/gateway/continuation";
import type { DesktopRuntimeState, DesktopResourceProcessRole, NativeTaskAttachmentRequest, NativeTaskAttachmentResult } from "@sovereign/control-plane-contract";
import type { ApprovalSurface } from "./approval-broker.js";
import type { ControlPlaneFailoverPolicy } from "./control-plane-failover.js";
import type { SandboxProcessRunner } from "./sandbox-manager.js";
import type { SecureMcpTunnelController, SecureTunnelControllerOptions } from "./secure-tunnel.js";

export type ControlPlaneFailoverPolicyOverrides = Partial<
  Omit<ControlPlaneFailoverPolicy, "routeOrder">
>;

export interface ControlPlanePrompt {
  readonly type: "warning" | "question";
  readonly title: string;
  readonly message: string;
  readonly detail: string;
  readonly buttons: readonly string[];
  readonly defaultId: number;
  readonly cancelId: number;
}

export interface ProtectedSecretRestore {
  readonly value: string;
  readonly encoded: string;
}

export interface ControlPlaneShellPort {
  chooseTaskAttachments?(request: NativeTaskAttachmentRequest): Promise<NativeTaskAttachmentResult>;
  pasteTaskAttachments?(request: NativeTaskAttachmentRequest): Promise<NativeTaskAttachmentResult>;
  chooseWorkspace(): Promise<string | null>;
  chooseSecureTunnelExecutable(): Promise<string | null>;
  protectSecret(value: string): Promise<string | null>;
  restoreSecret(encoded: string): Promise<ProtectedSecretRestore | null>;
  prompt(request: ControlPlanePrompt): Promise<number>;
}

export interface ControlPlaneControllerOptions {
  readonly userDataPath: string;
  readonly nativeAgentPath: string;
  readonly packagedTunnelClientPath?: string;
  readonly environmentWorkspaceRoot?: string;
  readonly runCompletionNotificationsEnabled?: boolean;
  readonly sandboxExecutablePath?: string;
  readonly sandboxExpectedVersion?: string;
  readonly sandboxExpectedExecutableSha256?: string;
  readonly sandboxRunner?: SandboxProcessRunner;
  readonly shell: ControlPlaneShellPort;
  readonly approvalSurface: ApprovalSurface;
  readonly onStateChanged?: (state: DesktopRuntimeState) => void;
  readonly secureTunnelFactory?: (
    options: SecureTunnelControllerOptions,
  ) => SecureMcpTunnelController;
  readonly controlPlaneFailoverPolicy?: ControlPlaneFailoverPolicyOverrides;
  readonly passiveCutoverCandidate?: boolean;
  /** Trusted local owner injection; never a remote tool or workspace setting. */
  readonly taskContinuationProvider?: NativeConversationContinuationProvider;
  readonly taskContinuationProviderFactory?: (workspaceRoot: string) => NativeConversationContinuationProvider;
  readonly taskContinuationAiwebConfigured?: boolean;
  /** Trusted local supervisor injection used to preserve existing MCP credentials. */
  readonly gatewayBearerToken?: string;
  /** Supplied only by an eligible product owner; isolated controllers publish nothing. */
  readonly onAuthoritativeGatewayConnection?: (
    endpoint: string,
    bearerToken: string,
  ) => Promise<void>;
}

export interface ControlPlaneOwnedProcess {
  readonly processId: number;
  readonly role: Extract<
    DesktopResourceProcessRole,
    "tunnel" | "managed-run" | "terminal" | "browser"
  >;
  readonly label: string;
}
