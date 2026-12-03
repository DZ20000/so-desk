export interface ProcessIdentity {
  readonly pid: number;
  readonly createdAt: string;
  readonly sessionId: number;
  readonly executable: string;
  readonly parentProcessId: number;
}
export interface OwnedProcessTree { readonly root: ProcessIdentity; readonly knownDescendants: readonly ProcessIdentity[]; }
export interface OwnedProcessStop {
  readonly schemaVersion: "scr.owned-process-stop/v1";
  readonly scope: "explicit-identities";
  readonly stopOrder: "descendants-before-root";
  readonly allRequestedExited: true;
  readonly processes: readonly { readonly identity: ProcessIdentity; readonly observation: "pid-absent" | "owned-handle-signaled"; readonly exitCode?: number; readonly terminationErrorCode?: number }[];
}
export interface FixedImageLaunch {
  readonly executable: string;
  readonly sha256: string;
  readonly transactionId: string;
  readonly role: "original" | "candidate" | "rollback";
  readonly receiptDirectory: string;
  readonly userDataPath: string;
}
export interface OwnedLaunchReceipt {
  readonly schemaVersion: "scr.owned-image-launch/v1";
  readonly userDataPath: string;
  readonly transactionId: string;
  readonly role: "original" | "candidate" | "rollback";
  readonly sha256: string;
  readonly process: ProcessIdentity;
  readonly primaryThreadId: number;
  readonly mechanism: "win32-breakaway-suspended-durable-receipt";
  readonly createdAt: string;
  readonly receiptPath: string;
}
export function captureProcessIdentity(pid: number): Promise<ProcessIdentity | null>;
export function observeProcessExit(identities: readonly ProcessIdentity[]): Promise<boolean[]>;
export function captureProcessTree(root: ProcessIdentity): Promise<OwnedProcessTree>;
export function stopExactProcessTree(input: { root: ProcessIdentity; knownDescendants?: readonly ProcessIdentity[]; timeoutMs?: number }): Promise<OwnedProcessStop>;
export function readOwnedLaunch(input: FixedImageLaunch): Promise<OwnedLaunchReceipt | null>;
export function launchPinnedImage(input: FixedImageLaunch): Promise<ProcessIdentity & { readonly transactionId: string; readonly role: "original" | "candidate" | "rollback"; readonly receiptPath: string; readonly repeated: boolean }>;
