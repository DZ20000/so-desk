import { beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => {
  const main = { pid: 41001, createdAt: "2026-12-01T00:00:00.1234567Z", sessionId: 2,
    parentProcessId: 41000, executable: "C:\\fixture\\sovereign-desktop-tauri.exe" };
  const owner = { transactionId: "4323d63f-b77a-412f-b449-4d7906820926", generation: 1,
    manifestSha256: "f".repeat(64), stateDirectory: "C:\\profile\\maintenance\\transactions\\4323d63f-b77a-412f-b449-4d7906820926" };
  return { main, owner, ownerKind: "held", requestMain: { ...main }, requestGeneration: 1, launchMain: { ...main },
    userDataPath: "C:\\profile", planUserDataPath: "C:\\profile", requestPresent: true };
});
const capture = vi.hoisted(() => vi.fn(async () => { throw new Error("Full identity capture is unavailable during recovery."); }));
vi.mock("@sovereign/control-plane", () => ({
  readMaintenanceOwner: vi.fn(async () => ({ kind: fixture.ownerKind, owner: fixture.owner })),
  writeMaintenanceMainIntent: vi.fn(),
}));
vi.mock("../src/upgrade-host-current-user.ts", () => ({ verifyUpgradeHostCurrentUser: vi.fn(async () => "S-1-5-21-1-2-3-1001") }));
vi.mock("../src/upgrade-host-config.ts", () => ({ readUpgradeHostConfig: vi.fn(async () => ({ manifest: { transactionId: fixture.owner.transactionId } })) }));
vi.mock("../src/upgrade-worker-plan.ts", () => ({
  sameUpgradePath: (a: string, b: string) => a.replaceAll("/", "\\").toLowerCase() === b.replaceAll("/", "\\").toLowerCase(),
  parseUpgradeWorkerPlan: () => ({ transactionId: fixture.owner.transactionId, owner: fixture.owner, installRoot: "C:\\fixture",
    userDataPath: fixture.planUserDataPath, imagePlan: { candidate: { files: [{ path: "sovereign-desktop-tauri.exe", sha256: "a".repeat(64) }] } } }),
  readPinnedUpgradeJson: vi.fn(async (path: string) => {
    if (!path.endsWith("recovery-request.json")) return {};
    if (!fixture.requestPresent) throw Object.assign(new Error(), { code: "ENOENT" });
    return { schemaVersion: "scr.maintenance-recovery-request/v1", transactionId: fixture.owner.transactionId,
      generation: fixture.requestGeneration, role: "candidate", main: fixture.requestMain, configSha256: "a".repeat(64), workerPlanSha256: "b".repeat(64) };
  }),
}));
vi.mock("../src/upgrade-image.mjs", () => ({ imageFile: vi.fn(), imageShellPath: () => "sovereign-desktop-tauri.exe", parseImagePlan: (value: unknown) => value }));
vi.mock("../src/upgrade-windows-process.mjs", () => ({ captureProcessIdentity: capture, readOwnedLaunch: vi.fn(async () => ({ process: fixture.launchMain })) }));
vi.mock("../src/upgrade-scheduler.mjs", () => ({ maintenanceTaskStatus: vi.fn(), startMaintenanceTask: vi.fn() }));
vi.mock("../src/upgrade-worker-client.mjs", () => ({ createUpgradeWorkerClient: vi.fn() }));

const { handleMaintenanceWorkerRequest } = await vi.importActual<{
  handleMaintenanceWorkerRequest(input: unknown, context: unknown): Promise<unknown>;
}>("../src/maintenance-retirement.mjs");
const fileTime = (birth: string) => (BigInt(Date.parse(birth))*10000n + BigInt(birth.slice(23,27)) + 116444736000000000n).toString();
const request = () => ({ operation: "recovery-status", createdAtFileTime: fileTime(fixture.main.createdAt) });
const context = () => ({ userDataPath: fixture.userDataPath, parentPid: fixture.main.pid });

describe("private native maintenance recovery request", () => {
  beforeEach(() => {
    fixture.ownerKind = "held"; fixture.requestGeneration = fixture.owner.generation;
    fixture.requestMain = { ...fixture.main }; fixture.launchMain = { ...fixture.main };
    fixture.planUserDataPath = fixture.userDataPath; fixture.requestPresent = true;
    vi.clearAllMocks();
  });
  it("binds the fixed launch to the native parent's exact birth without repeating failed full capture", async () => {
    await expect(handleMaintenanceWorkerRequest(request(), context())).resolves.toMatchObject({
      requested: true, transactionId: fixture.owner.transactionId, generation: 1, processId: fixture.main.pid,
    });
    expect(capture).not.toHaveBeenCalled();
  });
  it("ignores absent requests, released owners and requests for another shell", async () => {
    fixture.requestPresent = false;
    await expect(handleMaintenanceWorkerRequest(request(), context())).resolves.toEqual({ requested: false });
    fixture.requestPresent = true; fixture.ownerKind = "released";
    await expect(handleMaintenanceWorkerRequest(request(), context())).resolves.toEqual({ requested: false });
    fixture.ownerKind = "held"; fixture.requestMain.pid++;
    await expect(handleMaintenanceWorkerRequest(request(), context())).resolves.toEqual({ requested: false });
  });
  it("rejects another generation, profile, launch identity and reused native PID", async () => {
    fixture.requestGeneration++;
    await expect(handleMaintenanceWorkerRequest(request(), context())).rejects.toMatchObject({ code: "RECOVERY_SCOPE_MISMATCH" });
    fixture.requestGeneration--; fixture.planUserDataPath += "-another";
    await expect(handleMaintenanceWorkerRequest(request(), context())).rejects.toMatchObject({ code: "RECOVERY_SCOPE_MISMATCH" });
    fixture.planUserDataPath = fixture.userDataPath; fixture.launchMain.sessionId++;
    await expect(handleMaintenanceWorkerRequest(request(), context())).rejects.toMatchObject({ code: "RECOVERY_SCOPE_MISMATCH" });
    fixture.launchMain = { ...fixture.main };
    await expect(handleMaintenanceWorkerRequest({ ...request(), createdAtFileTime: (BigInt(request().createdAtFileTime)+1n).toString() }, context()))
      .rejects.toMatchObject({ code: "RECOVERY_SCOPE_MISMATCH" });
  });
  it("accepts no caller-supplied command, path or process target", async () => {
    await expect(handleMaintenanceWorkerRequest({ ...request(), command: "arbitrary" }, context())).rejects.toBeDefined();
  });
});
