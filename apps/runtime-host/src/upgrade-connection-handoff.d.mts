import type { UpgradeProcessIdentity, UpgradeWorkerPlan } from "./upgrade-worker-plan.js";
export interface UpgradeConnectionHandoffInputs {
  readonly plan: Pick<UpgradeWorkerPlan, "originalConnector" | "userDataPath" | "rollbackSettingsSha256">;
  readonly config: { readonly connector: { readonly executablePath: string; readonly trustedExecutableSha256: string } | null };
  readonly captureIdentity: (pid: number) => Promise<UpgradeProcessIdentity | null>;
  readonly imageFile: (path: string) => Promise<{ readonly sha256: string } | null>;
  readonly readSettings: (path: string, expectedSha256: string | null, maxBytes: number) => Promise<unknown>;
}
export declare function verifyUpgradeConnectionHandoff(input: UpgradeConnectionHandoffInputs): Promise<boolean>;
