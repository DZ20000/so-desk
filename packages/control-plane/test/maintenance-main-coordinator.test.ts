import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainMaintenanceCoordinator, type MainMaintenanceHooks } from "../src/maintenance-main-coordinator.js";
import { writeMaintenanceMainHandoff } from "../src/maintenance-main-handoff.js";
import { readMaintenanceOwner } from "../src/maintenance-owner.js";

const roots: string[] = [], coordinators: MainMaintenanceCoordinator[] = [];
beforeEach(() => { vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] }); });
afterEach(async () => {
  for (const coordinator of coordinators.splice(0)) coordinator.stop();
  await delay(30);
  vi.useRealTimers();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function settled(test: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (test()) return;
    await delay(10);
  }
  throw new Error("Bounded maintenance fixture did not settle.");
}
async function fixture(overrides: Partial<MainMaintenanceHooks> = {}) {
  const root = await mkdtemp(join(tmpdir(), "scr-maintenance-main-"));
  roots.push(root);
  const transactionId = randomUUID(), stateDirectory = join(root, "maintenance", "transactions", transactionId);
  await mkdir(stateDirectory, { recursive: true });
  const document = { schemaVersion: "scr.maintenance-owner/v1", transactionId, stateDirectory,
    manifestSha256: "a".repeat(64), expiresAt: new Date(Date.now() + 60_000).toISOString(), generation: 1 };
  async function owner(owner: "maintenance" | "released") {
    const temporary = join(root, "maintenance", randomUUID() + ".tmp");
    await writeFile(temporary, JSON.stringify({ ...document, owner }), { flag: "wx" });
    await rename(temporary, join(root, "maintenance", "active.json"));
  }
  await owner("maintenance");
  const hooks = {
    enqueue: vi.fn(overrides.enqueue ?? (async (operation: () => Promise<void>) => operation())),
    wantsTunnel: vi.fn(overrides.wantsTunnel ?? (() => true)),
    setMessage: vi.fn(overrides.setMessage ?? ((_message: string | null) => {})),
    suspend: vi.fn(overrides.suspend ?? (async () => {})),
    resume: vi.fn(overrides.resume ?? (async (_wantsTunnel: () => boolean) => {})),
    observe: vi.fn(overrides.observe ?? (() => null)),
  };
  const coordinator = new MainMaintenanceCoordinator(root, hooks);
  coordinators.push(coordinator);
  coordinator.start();
  return { coordinator, hooks, owner, root };
}
async function tick(milliseconds = 1_000) {
  await vi.advanceTimersByTimeAsync(milliseconds);
  await delay(30);
}

describe("main maintenance connection ownership", () => {
  it("restores captured intent once after release while keeping ordinary work serialized", async () => {
    let restoredTunnel: boolean | undefined;
    const { hooks, owner } = await fixture({ resume: async (wantsTunnel) => { restoredTunnel = wantsTunnel(); } });
    await tick(); await settled(() => hooks.suspend.mock.calls.length === 1);
    await owner("released"); await tick(); await settled(() => hooks.resume.mock.calls.length === 1);
    expect(restoredTunnel).toBe(true);
    expect(hooks.wantsTunnel).toHaveBeenCalledTimes(1);
    await tick(10_000);
    expect(hooks.resume).toHaveBeenCalledTimes(1);
  });

  it("keeps an explicit maintenance stop across restart despite automatic startup, until explicit start", async () => {
    const { coordinator, hooks, owner, root } = await fixture();
    await tick(); await settled(() => hooks.suspend.mock.calls.length === 1);
    coordinator.requestStop();
    await coordinator.flushRequestedIntent();
    await owner("released"); await tick(2_000);
    expect(hooks.resume).not.toHaveBeenCalled();
    expect(hooks.wantsTunnel).toHaveBeenCalledTimes(1);
    coordinator.stop();
    let resumed: boolean | undefined;
    const fresh = new MainMaintenanceCoordinator(root, {
      ...hooks, resume: async (wantsTunnel) => { resumed = wantsTunnel(); },
    });
    coordinators.push(fresh);
    expect(await fresh.allowsExternalTraffic()).toBe(false);
    fresh.requestStart(true);
    expect(await fresh.allowsExternalTraffic()).toBe(true);
    fresh.start(); await tick(); await settled(() => resumed !== undefined);
    expect(resumed).toBe(true);
  });

  it("observes an operator stop while connection restoration is awaiting", async () => {
    let unblock!: () => void, observed: boolean | undefined;
    const pending = new Promise<void>((resolve) => { unblock = resolve; });
    const resume = vi.fn(async (wantsTunnel: () => boolean) => { await pending; observed = wantsTunnel(); });
    const { coordinator, hooks, owner } = await fixture({ resume });
    await tick(); await settled(() => hooks.suspend.mock.calls.length === 1);
    await owner("released"); await tick(); await settled(() => resume.mock.calls.length === 1);
    coordinator.requestStop(); unblock();
    await settled(() => observed !== undefined);
    expect(observed).toBe(false);
  });

  it("does not mark an unsuccessful connector stop as suspended or lose the retry", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const suspend = vi.fn(async () => { if (suspend.mock.calls.length === 1) throw new Error("Owned connector still alive"); });
    const { hooks } = await fixture({ suspend });
    await tick(); await settled(() => warning.mock.calls.length === 1);
    await tick(4_000); expect(suspend).toHaveBeenCalledTimes(1);
    await tick(2_000); await settled(() => suspend.mock.calls.length === 2);
    expect(hooks.resume).not.toHaveBeenCalled();
    await tick(3_000); expect(suspend).toHaveBeenCalledTimes(2);
  });

  it("keeps only one queued ownership check and shuts it down before it can resume traffic", async () => {
    let queued: (() => Promise<void>) | undefined, unblock!: () => void;
    const pending = new Promise<void>((resolve) => { unblock = resolve; });
    const enqueue = vi.fn(async (operation: () => Promise<void>) => { queued = operation; await pending; await operation(); });
    const { coordinator, hooks } = await fixture({ enqueue });
    await tick(30_000); expect(enqueue).toHaveBeenCalledTimes(1); expect(queued).toBeDefined();
    coordinator.stop(); unblock(); await delay(30);
    expect(hooks.suspend).not.toHaveBeenCalled();
    expect(hooks.resume).not.toHaveBeenCalled();
    expect(hooks.observe).not.toHaveBeenCalled();
  });

  it("preserves captured tunnel intent if a new hold arrives while restoring", async () => {
    let observed: boolean | undefined, rehold!: () => Promise<void>, permits!: () => Promise<boolean>, reholdObserved = false;
    const resume = vi.fn(async (wantsTunnel: () => boolean) => {
      if (resume.mock.calls.length === 1) { await rehold(); expect(await permits()).toBe(false); reholdObserved = true; }
      else observed = wantsTunnel();
    });
    const { coordinator, hooks, owner } = await fixture({ resume });
    rehold = () => owner("maintenance"); permits = () => coordinator.allowsExternalTraffic();
    await tick(); await settled(() => hooks.suspend.mock.calls.length === 1);
    await owner("released"); await tick(); await settled(() => resume.mock.calls.length === 1 && reholdObserved);
    await tick(); await settled(() => hooks.suspend.mock.calls.length === 2);
    await owner("released"); await tick(); await settled(() => observed !== undefined);
    expect(observed).toBe(true);
    expect(hooks.wantsTunnel).toHaveBeenCalledTimes(1);
  });
});

describe("prior official connection across a new main process", () => {
  async function handoff(root: string, resumeTunnel: boolean) {
    const state = await readMaintenanceOwner(root);
    if (state.kind !== "held") throw new Error("Fixture owner missing");
    expect(await writeMaintenanceMainHandoff(root, state.owner, resumeTunnel)).toBe(true);
  }
  it("restores a manually active prior tunnel when the fresh main has auto-start disabled", async () => {
    let resumed: boolean | undefined;
    const f = await fixture({ wantsTunnel: () => false, resume: async wants => { resumed = wants(); } });
    const settings = '{"secureTunnelAutoStart":false}\n';
    await writeFile(join(f.root, "settings.json"), settings);
    await handoff(f.root, true);
    await tick(); await settled(() => f.hooks.suspend.mock.calls.length === 1);
    await f.owner("released"); await tick(); await settled(() => resumed !== undefined);
    expect(resumed).toBe(true);
    expect(f.hooks.wantsTunnel).not.toHaveBeenCalled();
    expect(await readFile(join(f.root, "settings.json"), "utf8")).toBe(settings);
    await tick(5_000); expect(f.hooks.resume).toHaveBeenCalledTimes(1);
  });
  it("does not turn an inactive prior connection into a tunnel merely because auto-start is configured", async () => {
    let resumed: boolean | undefined;
    const f = await fixture({ wantsTunnel: () => true, resume: async wants => { resumed = wants(); } });
    await handoff(f.root, false);
    await tick(); await settled(() => f.hooks.suspend.mock.calls.length === 1);
    await f.owner("released"); await tick(); await settled(() => resumed !== undefined);
    expect(resumed).toBe(false);
  });
  it("preserves stop then Gemini resume across a fresh main without restarting the official tunnel", async () => {
    const f = await fixture({ wantsTunnel: () => false });
    await handoff(f.root, true);
    await tick(); await settled(() => f.hooks.suspend.mock.calls.length === 1);
    f.coordinator.requestStop(); await f.coordinator.flushRequestedIntent();
    f.coordinator.requestStart(); await f.coordinator.flushRequestedIntent();
    f.coordinator.stop();
    let resumed: boolean | undefined;
    const fresh = new MainMaintenanceCoordinator(f.root, { ...f.hooks, resume: async wants => { resumed = wants(); } });
    coordinators.push(fresh);
    expect(await fresh.allowsExternalTraffic()).toBe(false);
    fresh.start(); await tick();
    await f.hooks.enqueue.mock.results.at(-1)?.value;
    await f.owner("released"); await tick(); await settled(() => resumed !== undefined);
    expect(resumed).toBe(false);
  });
  it("persists an explicit tunnel start made under maintenance across a fresh main", async () => {
    const f = await fixture({ wantsTunnel: () => false });
    await handoff(f.root, false);
    await tick(); await settled(() => f.hooks.suspend.mock.calls.length === 1);
    f.coordinator.requestStart(true); await f.coordinator.flushRequestedIntent();
    f.coordinator.stop();
    let resumed: boolean | undefined;
    const fresh = new MainMaintenanceCoordinator(f.root, { ...f.hooks, resume: async wants => { resumed = wants(); } });
    coordinators.push(fresh);
    expect(await fresh.allowsExternalTraffic()).toBe(false);
    fresh.start(); await tick();
    await f.hooks.enqueue.mock.results.at(-1)?.value;
    await f.owner("released"); await tick(); await settled(() => resumed !== undefined);
    expect(resumed).toBe(true);
  });
  it("does not replay a released handoff on a later ordinary startup", async () => {
    const f = await fixture({ wantsTunnel: () => false });
    await handoff(f.root, true); f.coordinator.stop();
    await f.owner("released");
    const resume = vi.fn(async (_wants: () => boolean) => {});
    const fresh = new MainMaintenanceCoordinator(f.root, { ...f.hooks, resume });
    coordinators.push(fresh);
    expect(await fresh.allowsExternalTraffic()).toBe(true);
    fresh.start(); await tick(5_000);
    expect(resume).not.toHaveBeenCalled();
  });
});
