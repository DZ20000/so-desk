import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  closed: false,
  readsAfterClose: 0,
  mode: "normal",
  host: { pid: 41001, createdAt: "2026-11-26T00:00:00Z", sessionId: 1, parentProcessId: 41000, executable: "" },
  child: { pid: 41002, createdAt: "2026-11-26T00:00:01Z", sessionId: 1, parentProcessId: 41001, executable: "" },
}));
const scheduler = vi.hoisted(() => ({
  closeMaintenanceHostTask: vi.fn(() => { fixture.closed = true; }),
  stopMaintenanceTask: vi.fn(() => { fixture.closed = true; }),
  removeMaintenanceTask: vi.fn((_receipt: { role: string }) => {}),
  maintenanceTaskStatus: vi.fn(() => fixture.closed ? { state: "Absent", absent: true } : { state: "Running" }),
}));
const processes = vi.hoisted(() => ({
  captureProcessIdentity: vi.fn(async (pid: number) => {
    const expected = pid === fixture.host.pid ? fixture.host : fixture.child;
    if (!fixture.closed) return expected;
    fixture.readsAfterClose++;
    if (fixture.mode === "live-child") return pid === fixture.child.pid ? fixture.child : null;
    if (fixture.mode === "drift-child") return pid === fixture.child.pid ? { ...fixture.child, executable: "changed.exe" } : null;
    if (fixture.mode === "reused-child") return pid === fixture.child.pid ? { ...fixture.child, createdAt: "2026-11-26T00:01:00Z" } : null;
    return fixture.readsAfterClose <= 2 ? expected : null;
  }),
  captureProcessTree: vi.fn(async () => {
    // A scheduler Job can finish between a later identity read and tree capture.
    if (fixture.closed) throw Object.assign(new Error("PROCESS_ROOT_ABSENT"), { code: "PROCESS_ROOT_ABSENT" });
    return { root: fixture.host, knownDescendants: [fixture.child] };
  }),
  stopExactProcessTree: vi.fn(async () => { throw new Error("A second stop races the scheduler Job."); }),
  readOwnedLaunch: vi.fn(),
  launchPinnedImage: vi.fn(),
}));
vi.mock("../src/upgrade-scheduler.mjs", () => scheduler);
vi.mock("../src/upgrade-windows-process.mjs", () => processes);
vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn(async () => {}) }));
vi.mock("../src/upgrade-image.mjs", () => ({
  parseImagePlan: (value: unknown) => value,
  imagePin: (value: unknown) => value,
  imageShellPath: () => "desktop.exe",
  createImageTransaction: () => ({}),
  imageFile: vi.fn(),
}));

// Type only the surface used by this fixture; the production adapter is JavaScript.
const { createWindowsUpgradeEffects } = await vi.importActual<{
  createWindowsUpgradeEffects(input: unknown): Promise<{ cleanup(): Promise<void> }>;
}>("../src/upgrade-windows-effects.mjs");

describe.skipIf(process.platform !== "win32")("maintenance host cleanup", () => {
  let directory: string;
  const transactionId = "4323d63f-b77a-412f-b449-4d7906820926";
  const ownerId = "S-1-5-21-1-2-3-1001";
  beforeEach(async () => {
    vi.clearAllMocks();
    fixture.closed = false;
    fixture.readsAfterClose = 0;
    fixture.mode = "normal";
    directory = await mkdtemp(join(tmpdir(), "scr-host-close-unit-"));
    fixture.host.executable = join(directory, "runner", "node.exe");
    fixture.child.executable = join(directory, "runner", "child.exe");
    await writeFile(join(directory, "worker-task-receipt.json"), JSON.stringify({
      taskName: "SovereignMaintenanceWorker-" + transactionId, ownerId, role: "worker",
    }));
  });
  afterEach(async () => { vi.restoreAllMocks(); await rm(directory, { recursive: true, force: true }); });
  async function effects() {
    const original = { manifestSha256: "f".repeat(64) }, candidate = { manifestSha256: "a".repeat(64) }, rollback = { manifestSha256: "b".repeat(64) };
    const manifest = { schemaVersion: "scr.maintenance-manifest/v2", transactionId, ownerId, original, candidate, rollback };
    return createWindowsUpgradeEffects({
      stateDirectory: directory,
      config: { manifest },
      plan: {
        schemaVersion: "scr.upgrade-worker-plan/v2", transactionId, installRoot: directory,
        imagePlan: { schemaVersion: "scr.fixed-maintenance-image/v2", transactionId, original, candidate, rollback },
        original: { root: { ...fixture.host, executable: join(directory, "desktop.exe") } },
        hostTaskReceipt: {
          schemaVersion: "scr.maintenance-task-receipt/v1", role: "host", ownerId,
          taskName: "SovereignMaintenanceHost-" + transactionId,
          pins: { transactionId, stateDirectory: directory },
        },
      },
      journal: { events: [] },
      api: { observedHost: () => fixture.host },
    });
  }
  it("waits for the scheduler-owned host and child to exit without recapturing a stopped tree", async () => {
    await (await effects()).cleanup();
    expect(fixture.readsAfterClose).toBeGreaterThan(2);
    expect(processes.captureProcessTree).toHaveBeenCalledTimes(1);
    expect(processes.stopExactProcessTree).not.toHaveBeenCalled();
    expect(scheduler.removeMaintenanceTask).toHaveBeenCalledTimes(1);
    expect(scheduler.removeMaintenanceTask.mock.calls[0]?.[0]).toMatchObject({ role: "worker" });
  });
  it("does not accept a surviving owned child as a completed close", async () => {
    fixture.mode = "live-child";
    const owned = await effects();
    vi.spyOn(Date, "now").mockReturnValueOnce(0).mockReturnValue(15_001);
    await expect(owned.cleanup()).rejects.toMatchObject({ code: "MAINTENANCE_HOST_EXIT_UNCONFIRMED" });
    expect(scheduler.removeMaintenanceTask).not.toHaveBeenCalled();
  });
  it("rejects a changed executable with the original PID and birth", async () => {
    fixture.mode = "drift-child";
    await expect((await effects()).cleanup()).rejects.toMatchObject({ code: "PROCESS_IDENTITY_CHANGED" });
    expect(scheduler.removeMaintenanceTask).not.toHaveBeenCalled();
  });
  it("does not stop a new process that reused a captured child's PID", async () => {
    fixture.mode = "reused-child";
    await (await effects()).cleanup();
    expect(processes.stopExactProcessTree).not.toHaveBeenCalled();
    expect(scheduler.removeMaintenanceTask).toHaveBeenCalledTimes(1);
  });

});
