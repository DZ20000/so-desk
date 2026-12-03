import type { SovereignTaskWindowsApi } from "../task-window-contract.js";
import type { SovereignWindowChromeApi } from "../window-chrome-contract.js";
import type {
  SovereignApprovalApi,
  DesktopRendererHandoff,
  SovereignDesktopApi,
} from "../shared.js";

declare global {
  interface Window {
    readonly sovereign: SovereignDesktopApi;
    readonly sovereignWindow?: SovereignWindowChromeApi;
    readonly sovereignTaskWindows?: SovereignTaskWindowsApi;
    readonly sovereignApproval: SovereignApprovalApi;
    readonly __SOVEREIGN_RENDERER_HANDOFF__?: DesktopRendererHandoff | null;
  }
}

export {};
