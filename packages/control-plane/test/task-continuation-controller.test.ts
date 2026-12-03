import type { ConversationContinuationAttempt } from "@sovereign/gateway/continuation";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startGatewayRuntime, type GatewayRuntimeHandle } from "@sovereign/gateway/runtime";
import { ControlPlaneController } from "@sovereign/control-plane";
import { TaskRegistry } from "../src/task-registry.js";
import { DEFAULT_CONTROL_PLANE_SETTINGS, writeControlPlaneSettings } from "../src/settings.js";
import { handleTaskControlRequest } from "../../../apps/runtime-host/src/task-control-requests.js";
import type { TaskContinuationStatus } from "@sovereign/control-plane-contract";

vi.mock("@sovereign/gateway/runtime", () => ({ RUNTIME_VERSION: "0.1.9", startGatewayRuntime: vi.fn() }));
const cleanup: (() => Promise<void>)[] = [];
beforeEach(() => {
  vi.mocked(startGatewayRuntime).mockReset().mockImplementation(async () => {
    let acceptingRequests = true;
    const traffic = () => ({ generation: 1, acceptingRequests });
    return {
      endpoint: "http://127.0.0.1:42000/mcp", manifest: { digest: "fixture", tools: [] }, sessionCount: () => 0,
      assertCutoverReady: () => {},
      trafficStatus: traffic, quiesceTraffic: () => { acceptingRequests = false; return traffic(); },
      resumeTraffic: () => { acceptingRequests = true; return traffic(); }, stop: vi.fn(async () => {}),
    } as unknown as GatewayRuntimeHandle;
  });
});
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
async function fixture(registeredOwner = true, passive = false, hooks: { autoStart?: boolean; publish?: () => Promise<void> } = {}) {
  const root = await mkdtemp(join(tmpdir(), "scr-continuation-owner-")), workspace = join(root, "workspace"); await mkdir(workspace);
  await writeControlPlaneSettings(join(root, "settings.json"), { ...DEFAULT_CONTROL_PLANE_SETTINGS, workspaceRoot: workspace, autoStart: hooks.autoStart ?? true });
  const registry = new TaskRegistry({ databasePath: join(root, "tasks.sqlite") });
  const task = registry.createTask({ projectRoot: workspace, title: "Original task", agentId: "owner", agentName: "Owner" }, "principal", workspace, "agent", "owner-session");
  const target = { kind: "codex" as const, threadId: "bound-thread", hostId: "bound-host" };
  registry.continuationStore().bind(task.id, 0, task, target, false);
  const send = vi.fn(async (attempt: ConversationContinuationAttempt) => ({ status: "accepted" as const, transport: "native" as const,
    receipt: { attemptId: attempt.attemptId, target: attempt.target, acceptedAt: new Date().toISOString(), evidence: "native-verified-target-tool-success" as const } }));
  const controller = new ControlPlaneController({ userDataPath: root, nativeAgentPath: join(root, "unused-native-agent.exe"), passiveCutoverCandidate: passive,
    ...(registeredOwner ? { onAuthoritativeGatewayConnection: async () => { await hooks.publish?.(); } } : {}),
    taskContinuationProvider: { inspectTarget: async selected => ({ target: selected, native: "ready", activity: "idle", verified: true }),
      listTargets: async () => ({ native: "ready", targets: [{ target, title: "Original", activity: "idle" }], nextCursor: null }), sendOnce: send },
    shell: { chooseWorkspace: async () => null, chooseSecureTunnelExecutable: async () => null, protectSecret: async () => null,
      restoreSecret: async () => null, prompt: async () => 0 }, approvalSurface: { present: async () => "deny" },
  });
  cleanup.push(async () => { await controller.shutdown(); registry.close(); await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }); });
  await controller.initialize();
  return { controller, registry, task, target, send,
    rpc: (method: Parameters<typeof handleTaskControlRequest>[1], params: unknown) => handleTaskControlRequest(controller, method, params, async () => null),
  };
}

describe("Task continuation at the local Runtime Host boundary", () => {
  it.each(["stop", "quiesce"] as const)("does not let pending publication resume after %s", async action => {
    let entered!: () => void, release!: () => void;
    const published = new Promise<void>(resolve => { entered = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const f = await fixture(true, false, { autoStart: false, publish: async () => { entered(); await held; } });
    f.controller.addTaskUserMessage(f.task.id, "Pending before runtime publication.");
    const continuation = f.controller.taskContinuation(), original = continuation.activate.bind(continuation);
    const observed: string[] = [];
    vi.spyOn(continuation, "activate").mockImplementation((...args) => { original(...args); observed.push(continuation.status(f.task.id).availability); });
    const starting = f.controller.start(); await published;
    const stopping = action === "stop" ? f.controller.stop() : Promise.resolve(f.controller.quiesceForCutover());
    release(); await starting; await stopping;
    await new Promise<void>(resolve => setImmediate(resolve));
    expect({ eligibilityAfterStalePublication: observed, sends: f.send.mock.calls.length }).toEqual({ eligibilityAfterStalePublication: ["paused"], sends: 0 });
    expect(continuation.status(f.task.id).dispatches[0]?.status).toBe("queued");
    if (action === "stop") await f.controller.start();
    else f.controller.resumeGatewayAfterCutover(1);
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledTimes(1));
  });


  it("keeps a stop authoritative when it happens before Gateway startup reaches publication", async () => {
    const f = await fixture(true, false, { autoStart: false });
    f.controller.addTaskUserMessage(f.task.id, "Saved before delayed Gateway initialization.");
    let entered!: () => void, release!: () => void;
    const enteredGateway = new Promise<void>(resolve => { entered = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const regularStart = vi.mocked(startGatewayRuntime).getMockImplementation()!;
    vi.mocked(startGatewayRuntime).mockImplementationOnce(async (...args) => { entered(); await held; return await regularStart(...args); });
    const starting = f.controller.start(); await enteredGateway;
    const stopping = f.controller.stop(); release();
    await starting; await stopping; await new Promise<void>(resolve => setImmediate(resolve));
    expect(f.send).not.toHaveBeenCalled();
    expect(f.controller.taskContinuation().status(f.task.id)).toMatchObject({ availability: "paused", dispatches: [expect.objectContaining({ status: "queued" })] });
    await f.controller.start(); await vi.waitFor(() => expect(f.send).toHaveBeenCalledTimes(1));
  });

  it("does not treat stopping only the tunnel as stopping the active local continuation owner", async () => {
    const f = await fixture(); await f.controller.stopSecureTunnel();
    f.controller.addTaskUserMessage(f.task.id, "Continue locally with the tunnel stopped.");
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledTimes(1));
    expect(f.controller.taskContinuation().status(f.task.id).availability).toBe("ready");
  });

  it("routes trusted local read/list/save through the real controller without acknowledging the user message", async () => {
    const f = await fixture();
    expect(await f.rpc("tasks.continuation.read", { taskId: f.task.id })).toMatchObject({ availability: "ready", generation: 1 });
    expect(await f.rpc("tasks.continuation.targets", { taskId: f.task.id, kind: "codex" })).toMatchObject({ targets: [{ target: f.target, title: "Original" }] });
    expect(f.send).not.toHaveBeenCalled();
    await f.rpc("tasks.message.user", { taskId: f.task.id, content: "Continue via the selected original conversation." });
    await vi.waitFor(() => expect(f.controller.taskContinuation().status(f.task.id).dispatches[0]?.status).toBe("accepted"));
    expect(f.registry.detail(f.task.id).messages.find(message => message.role === "user")?.acknowledgedAt).toBeNull();
    await f.rpc("tasks.continuation.unbind", { taskId: f.task.id, expectedGeneration: 1 });
    expect(await f.rpc("tasks.continuation.read", { taskId: f.task.id })).toMatchObject({ binding: null, generation: 2 });
  });

  it("keeps a warmed candidate silent until formal promotion and an ordinary controller silent throughout", async () => {
    const candidate = await fixture(true, true);
    candidate.controller.addTaskUserMessage(candidate.task.id, "Saved while candidate is passive.");
    await Promise.resolve(); expect(candidate.send).not.toHaveBeenCalled();
    expect(candidate.controller.taskContinuation().status(candidate.task.id).availability).toBe("paused");
    await candidate.controller.promoteCutoverCandidate("fixture-promotion", false);
    await vi.waitFor(() => expect(candidate.send).toHaveBeenCalledTimes(1));
    const isolated = await fixture(false, false);
    isolated.controller.addTaskUserMessage(isolated.task.id, "An unregistered controller must not send.");
    await Promise.resolve(); expect(isolated.send).not.toHaveBeenCalled();
    expect((await isolated.rpc("tasks.continuation.read", { taskId: isolated.task.id }) as TaskContinuationStatus).availability).toBe("paused");
  });

  it("holds messages across stop and cutover detach and resumes only the same binding", async () => {
    const f = await fixture(); await f.controller.stop();
    f.controller.addTaskUserMessage(f.task.id, "Saved while stopped."); await Promise.resolve(); expect(f.send).not.toHaveBeenCalled();
    await f.controller.start(); await vi.waitFor(() => expect(f.send).toHaveBeenCalledTimes(1));
    await f.controller.detachExternalTrafficForCutover("fixture-cutover");
    f.controller.addTaskUserMessage(f.task.id, "Saved while detached."); await Promise.resolve(); expect(f.send).toHaveBeenCalledTimes(1);
    await f.controller.resumeExternalTrafficAfterCutover("fixture-cutover", false);
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledTimes(2));
  });
});
