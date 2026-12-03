import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, it } from "vitest";
import { TOOL_DEFINITIONS_BUNDLE_MARKER } from "../src/tool-definitions-update.js";
import { startGatewayRuntime } from "@sovereign/gateway/runtime";
import { TaskRegistry } from "../../../packages/control-plane/src/task-registry.js";
import { applyControllerToolDefinitionsUpdate } from "../../../packages/control-plane/src/controller-tool-update.js";

it.runIf(process.platform === "win32")("loads verified bundle bytes in the actual Host while the external session and job keep their owner", async () => {
  const root = await mkdtemp(resolve(".sovereign/scratch/host-tool-update-"));
  const workspace = join(root, "workspace"), slot = join(root, "slot");
  await mkdir(workspace); await mkdir(slot);
  await writeFile(join(workspace, "input.txt"), "original file");
  const preparationEntered = join(root, "preparation-entered"), preparationRelease = join(root, "preparation-release");
  let fixtureRunId: string | null = null;
  const session = randomBytes(32).toString("base64url"), token = randomBytes(32).toString("base64url");
  const child = spawn(process.execPath, [resolve("apps/runtime-host/dist/bundle/runtime-host.cjs")], {
    windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: {
      ...process.env, SCR_CONTROL_SESSION_SECRET: session, SCR_CONTROL_USER_DATA_PATH: root,
      SCR_CONTROL_PARENT_PID: String(process.pid), SCR_CONTROL_NATIVE_AGENT_PATH: resolve("apps/desktop/native/bin/SovereignNativeAgent.exe"),
      SCR_WORKSPACE_ROOT: workspace, SCR_RUNTIME_GATEWAY_BEARER_TOKEN: token, SCR_RUN_COMPLETION_NOTIFICATIONS: "0",
    },
  });
  let buffer = "", stderr = "", readyCount = 0, succeeded = false;
  const closed = new Promise<void>(r => child.once("close", () => r()));
  let ready!: (value: any) => void;
  const readyPromise = new Promise<any>((r, reject) => {
    const timer = setTimeout(() => reject(new Error(`Host readiness failed: ${history.join("\n")}\n${stderr}`)), 5_000);
    ready = value => { clearTimeout(timer); r(value); };
    child.once("close", code => { clearTimeout(timer); reject(new Error(`Host exited ${code}: ${stderr}`)); });
  });
  const pending = new Map<string, (value: any) => void>();
  const history: string[] = [];
  child.stderr.setEncoding("utf8").on("data", text => { stderr += text; });
  child.stdout.setEncoding("utf8").on("data", (text: string) => {
    buffer += text;
    while (buffer.includes("\n")) {
      const end = buffer.indexOf("\n"), line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      history.push(JSON.stringify(message));
      expect(message.session).toBe(session);
      if (message.kind === "request") child.stdin.write(JSON.stringify({ v: 1, session, kind: "response", id: message.id, ok: true,
        result: message.method === "approval.present" ? "allow-once" : message.method === "workspace.choose" ? workspace : null }) + "\n");
      if (message.event === "host.ready") { readyCount += 1; ready(message.payload); }
      if (message.kind === "response") pending.get(message.id)?.(message);
    }
  });
  const request = (method: string, params = {}) => new Promise<any>((r, reject) => {
    history.push(`REQUEST ${method}`);
    const timer = setTimeout(() => reject(new Error(`Host request timed out: ${method}; ${stderr}`)), 5_000);
    const id = String(pending.size); pending.set(id, value => { clearTimeout(timer); r(value); });
    child.stdin.write(JSON.stringify({ v: 1, session, kind: "request", id, method, params }) + "\n");
  });
  const client = new Client({ name: "host-same-session-update", version: "1" });
  const call = async (name: string, args = {}) => {
    history.push(`CALL ${name}`);
    const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 5_000 });
    expect(reply.isError, JSON.stringify(reply)).not.toBe(true);
    return (reply.structuredContent as { result: Record<string, any> }).result;
  };
  const apply = async (bytes: string | Buffer) => {
    await writeFile(join(slot, "runtime-host.cjs"), bytes);
    return request("tool-definitions.update", { slotRoot: slot, sha256: createHash("sha256").update(bytes).digest("hex") });
  };
  try {
    const payload = await readyPromise;
    expect(payload).toMatchObject({ processId: child.pid, state: { phase: "running" } });
    expect(await request("permission.set", { profile: "consequential" })).toMatchObject({ ok: true });
    const endpoint = payload.state.endpoint;
    const transport = new StreamableHTTPClientTransport(new URL(endpoint), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
    await client.connect(transport as unknown as Parameters<Client["connect"]>[0]);
    const sessionId = transport.sessionId;
    expect((await call("files.read", { path: "input.txt" })).content).toBe("original file");
    const task = await call("tasks.create", { title: "Retain owner", agentId: "owner", agentName: "Owner", status: "running" });
    const run = await call("terminal.start", { command: "while (-not (Test-Path finish)) { Start-Sleep -Milliseconds 30 }; Add-Content completed.txt completed; Write-Output finished-once", timeoutMs: 15_000 });
    fixtureRunId = run.id;
    const owners = (await request("owned-processes.list")).result;
    const sentinel = join(root, "must-not-execute");
    const wrongRole = `require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, 'wrong role');`;
    expect(await apply(wrongRole)).toMatchObject({ ok: false, error: { message: expect.stringContaining("does not support") } });
    await expect(readFile(sentinel)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await call("files.read", { path: "input.txt" })).content).toBe("original file");
    const bundle = await readFile(resolve("apps/runtime-host/dist/bundle/runtime-host.cjs"), "utf8");
    expect(bundle.startsWith(TOOL_DEFINITIONS_BUNDLE_MARKER)).toBe(true);
    const candidate = bundle + `\nconst originalPrepare = exports.toolDefinitionsUpdate.prepare;
      exports.toolDefinitionsUpdate.prepare = async context => {
        const fs = require("node:fs/promises");
        await fs.writeFile(${JSON.stringify(preparationEntered)}, "entered");
        for (;;) {
          try { await fs.readFile(${JSON.stringify(preparationRelease)}); break; }
          catch (error) { if (error.code !== "ENOENT") throw error; }
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        return (await originalPrepare(context)).map(definition => definition.spec.name === "files.read" ? {
          ...definition, execute: async (ctx, input) => ({ ...await definition.execute(ctx, input), loadedBundleRevision: "candidate-2" })
        } : definition);
      };`;
    const publishing = apply(candidate);
    const preparedUntil = Date.now() + 3_000;
    while (await readFile(preparationEntered, "utf8").catch(() => null) !== "entered") {
      if (Date.now() >= preparedUntil) throw new Error("The actual Host did not enter candidate preparation.");
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    // The one original MCP transport must execute business tools while the
    // actual Host is still preparing; a maintenance-only response cannot pass.
    const duringRead = await call("files.read", { path: "input.txt" });
    expect(duringRead.content).toBe("original file");
    expect(duringRead.loadedBundleRevision).toBeUndefined();
    expect((await call("tasks.heartbeat", { taskId: task.id, agentId: "owner" })).task.id).toBe(task.id);
    expect((await call("runs.get", { runId: run.id })).state).toBe("running");
    expect((await request("owned-processes.list")).result).toEqual(owners);
    expect(transport.sessionId).toBe(sessionId);
    await writeFile(preparationRelease, "publish");
    expect(await publishing).toMatchObject({ ok: true, result: { scope: "tool-definitions", lifetime: "current-owner", runtimeReplaced: false, processId: child.pid } });
    expect((await call("files.read", { path: "input.txt" }))).toMatchObject({ content: "original file", loadedBundleRevision: "candidate-2" });
    expect((await call("tasks.heartbeat", { taskId: task.id, agentId: "owner" })).task.id).toBe(task.id);
    expect((await request("owned-processes.list")).result).toEqual(owners);
    expect((await call("runs.get", { runId: run.id })).state).toBe("running");
    expect(transport.sessionId).toBe(sessionId); expect(readyCount).toBe(1);
    const rejected = bundle + "\nexports.toolDefinitionsUpdate.prepare = async () => { throw new Error('candidate preparation rejected'); };";
    expect(await apply(rejected)).toMatchObject({ ok: false, error: { message: expect.stringContaining("candidate preparation rejected") } });
    expect((await call("files.read", { path: "input.txt" }))).toMatchObject({ content: "original file", loadedBundleRevision: "candidate-2" });
    expect((await call("runs.get", { runId: run.id })).state).toBe("running");
    expect(transport.sessionId).toBe(sessionId);
    const waiting = call("runs.wait", { runId: run.id, waitMs: 10_000 });
    await writeFile(join(workspace, "finish"), "finish");
    let result = await waiting;
    while (result.state === "running") result = await call("runs.wait", { runId: run.id, waitMs: 10_000 });
    expect(result).toMatchObject({ state: "succeeded", exitCode: 0, cancelRequested: false });
    expect((await readFile(join(workspace, "completed.txt"), "utf8")).trim()).toBe("completed");
    expect(transport.sessionId).toBe(sessionId);
    succeeded = true;
  } finally {
    if (!succeeded) await writeFile(join(root, "host-failure.txt"), history.join("\n") + "\nSTDERR\n" + stderr);
    await writeFile(preparationRelease, "release");
    await writeFile(join(workspace, "finish"), "finish");
    if (!succeeded && fixtureRunId !== null) await call("runs.wait", { runId: fixtureRunId, waitMs: 10_000 });
    await client.close();
    if (child.exitCode === null) { await request("shutdown"); await closed; }
    if (succeeded) await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    else await writeFile(join(root, "host-stderr.txt"), stderr);
  }
});

it("restores already published workspaces when a later workspace rejects the same candidate", async () => {
  const root = await mkdtemp(resolve(".sovereign/scratch/workspace-tool-update-"));
  const second = join(root, "second"); await mkdir(second);
  const registry = new TaskRegistry({ databasePath: join(root, "tasks.sqlite") });
  const runtime = await startGatewayRuntime({ workspaceRoot: root, port: 0, bearerToken: randomBytes(32).toString("base64url"),
    auditPath: join(root, "audit.sqlite"), watchToolPacks: false, runCompletionNotificationsEnabled: false });
  try {
    await writeFile(join(root, "input.txt"), "initial");
    await runtime.registerWorkspace({ id: "second", root: second });
    const originalDigest = runtime.manifest.digest;
    await expect(applyControllerToolDefinitionsUpdate(runtime, registry, context => {
      if (context.workspaceId === "second") throw new Error("later workspace rejects");
      return context.definitions.filter(({ spec }) => spec.name === "files.read").map(definition => ({
        ...definition, spec: { ...definition.spec, version: "rejected" }, execute: async () => ({ leakedCandidate: true }),
      }));
    })).rejects.toThrow("later workspace rejects");
    expect(runtime.manifest.digest).toBe(originalDigest);
    expect(await runtime.invokeTool("files.read", { path: "input.txt" })).toMatchObject({ content: "initial" });
    await runtime.reloadToolPacks();
    expect(await runtime.invokeTool("files.read", { path: "input.txt" })).toMatchObject({ content: "initial" });
  } finally {
    await runtime.stop(); registry.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
