import { EventEmitter } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SecureMcpTunnelController } from "../src/secure-tunnel.js";
import { terminateChild, waitForChildExit } from "../src/secure-tunnel-support.js";

afterEach(() => { vi.useRealTimers(); });

async function realChildFixture(terminate: (child: ChildProcess) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "scr-connector-exit-"));
  await mkdir(join(root, "tunnel"));
  let child: ChildProcess | undefined;
  const controller = new SecureMcpTunnelController({
    healthUrlFile: join(root, "tunnel", "health.txt"),
    configuredExecutablePath: process.execPath,
    startupReadyTimeoutMs: 10,
    healthProbeIntervalMs: 10_000,
    spawnConnector: (_path, _args, options) => {
      child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        ...options, windowsHide: true, shell: false,
      });
      return child;
    },
    terminateConnector: terminate,
  });
  controller.configure({
    executablePath: process.execPath,
    trustedExecutableSha256: createHash("sha256").update(await readFile(process.execPath)).digest("hex"),
    tunnelId: "tunnel_" + "a".repeat(32),
    runtimeApiKey: "synthetic-test-key-only",
    controlPlaneProxyUrl: null,
  });
  await controller.start({
    gatewayEndpoint: "http://127.0.0.1:42424/mcp",
    gatewayBearerToken: "synthetic-bearer-test-only",
  });
  if (child === undefined || child.pid === undefined) throw new Error("Owned harmless child was not created.");
  return {
    controller, child,
    async dispose() {
      if (child!.exitCode === null && child!.signalCode === null) child!.kill();
      if (!await waitForChildExit(child!, 5_000)) throw new Error("Owned test child did not exit; fixture retained.");
      await controller.shutdown();
      await rm(root, { recursive: true, force: true });
    },
  };
}

describe("connector termination evidence", () => {
  it("rejects an unobserved helper termination after bounded waits", async () => {
    vi.useFakeTimers();
    const child = Object.assign(new EventEmitter(), {
      exitCode: null, signalCode: null, pid: undefined, kill: vi.fn(() => false),
    }) as unknown as ChildProcess;
    const rejected = expect(terminateChild(child)).rejects.toThrow("exit could not be confirmed");
    await vi.advanceTimersByTimeAsync(7_001);
    await rejected;
    expect(child.kill).toHaveBeenCalledTimes(2);
  });

  it("retains the exact live child and rejects stop when termination fails", async () => {
    const fixture = await realChildFixture(async () => {});
    try {
      const pid = fixture.child.pid;
      await expect(fixture.controller.stop()).rejects.toThrow("connection ownership is retained");
      expect(fixture.child.exitCode).toBeNull();
      expect(fixture.child.signalCode).toBeNull();
      expect(fixture.controller.state()).toMatchObject({ phase: "error", processId: pid });
      fixture.child.kill();
      expect(await waitForChildExit(fixture.child, 5_000)).toBe(true);
      expect(await fixture.controller.stop()).toMatchObject({ phase: "stopped", processId: null });
    } finally { await fixture.dispose(); }
  }, 12_000);

  it("clears ownership only after the actual owned process exits", async () => {
    const fixture = await realChildFixture(async (child) => {
      child.kill();
      if (!await waitForChildExit(child, 5_000)) throw new Error("Harmless child exit was not observed.");
    });
    try {
      expect(await fixture.controller.stop()).toMatchObject({ phase: "stopped", processId: null });
      expect(fixture.child.exitCode !== null || fixture.child.signalCode !== null).toBe(true);
    } finally { await fixture.dispose(); }
  }, 10_000);
});
