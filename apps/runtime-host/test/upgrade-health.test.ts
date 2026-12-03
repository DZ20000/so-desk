import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ clock: 0, held: false, externalReady: false,
  shell: { pid: 41001, createdAt: "2026-12-01T00:00:00.0000000Z", sessionId: 2, parentProcessId: 41000, executable: "" },
  host: { pid: 41002, createdAt: "2026-12-01T00:00:01.0000000Z", sessionId: 2, parentProcessId: 41001, executable: "" } }));
vi.mock("node:child_process", () => ({ spawnSync: () => ({ status: 0, stdout: JSON.stringify([{ LocalPort: 43210, OwningProcess: fixture.host.pid }]) }) }));
vi.mock("node:timers/promises", () => ({ setTimeout: async (ms: number) => { fixture.clock += ms; } }));
vi.mock("@sovereign/control-plane", () => ({ readMaintenanceMainIntent: async () => ({ kind: "resume" }) }));
vi.mock("../src/upgrade-windows-process.mjs", () => ({
  captureProcessIdentity: async (pid: number) => pid === fixture.shell.pid ? fixture.shell : fixture.host,
  captureProcessTree: async () => ({ root: fixture.shell, knownDescendants: [fixture.host] }),
}));
vi.mock("../src/upgrade-worker-plan.ts", () => ({
  sameUpgradePath: (a: string, b: string) => a.toLowerCase() === b.toLowerCase(),
  readPinnedUpgradeJson: async () => ({ schemaVersion: "scr.maintenance-main-ready/v1", transactionId: "transaction", generation: 1,
    processId: fixture.host.pid, gatewayEndpoint: "http://127.0.0.1:43210/mcp", observedAt: new Date(fixture.clock).toISOString(),
    connectionIntent: "resume", maintenanceHeld: fixture.held, externalConnectionReady: fixture.externalReady }),
}));
const { verifyOwnedUpgradeMain } = await vi.importActual<{ verifyOwnedUpgradeMain(input: unknown): Promise<unknown> }>("../src/upgrade-health.mjs");

describe("fixed local-only maintenance health", () => {
  const health = { runtimeVersion: "0.1.18", toolCount: 10, manifestDigest: "a".repeat(64) };
  const input = () => ({ plan: { installRoot: "C:\\fixture", userDataPath: "C:\\profile", transactionId: "transaction", owner: { generation: 1 }, candidateHealth: health },
    stateDirectory: "C:\\profile\\maintenance", shell: fixture.shell, stage: "candidate-connected", deadline: fixture.clock+1000 });
  beforeEach(() => {
    fixture.clock = Date.parse("2026-12-01T00:02:00Z"); fixture.held = false; fixture.externalReady = false;
    fixture.shell.executable = join("C:\\fixture", "sovereign-desktop-tauri.exe"); fixture.host.executable = join("C:\\fixture", "node", "node.exe");
    vi.spyOn(Date, "now").mockImplementation(() => fixture.clock);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ status: "ok", transport: "streamable-http", ...health })));
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  it("verifies local process, listener and HTTP pins without claiming an external connection", async () => {
    await expect(verifyOwnedUpgradeMain({ ...input(), requiresExternalConnection: false })).resolves.toMatchObject({
      source: "owned-main-receipt-and-loopback", externalConnectionValidated: false,
    });
  });
  it("keeps requiring real external readiness for a configured connector", async () => {
    await expect(verifyOwnedUpgradeMain(input())).rejects.toMatchObject({ code: "HEALTH_NOT_READY" });
    fixture.externalReady = true;
    await expect(verifyOwnedUpgradeMain(input())).resolves.toMatchObject({ externalConnectionValidated: true });
  });
  it("does not permit a local candidate to resume before ownership is released", async () => {
    fixture.held = true;
    await expect(verifyOwnedUpgradeMain({ ...input(), requiresExternalConnection: false })).rejects.toMatchObject({ code: "HEALTH_NOT_READY" });
  });
});
