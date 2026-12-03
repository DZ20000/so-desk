import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerGeminiLocalConnection } from "../../gateway/src/gemini-local-connection.js";
import { localMcpServer } from "../../gateway/test/fixtures/local-mcp-server.js";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
let temporary: string;
let bundle: string;
beforeAll(async () => {
  temporary = await mkdtemp(join(tmpdir(), "scr-local-mcp-entry-"));
  const outDir = join(temporary, "bundle");
  await build({
    configFile: join(repo, "apps/runtime-host/vite.config.ts"), logLevel: "error",
    build: { outDir, sourcemap: false, emptyOutDir: true },
  });
  bundle = join(outDir, "runtime-host.cjs");
}, 60_000);
afterAll(async () => { if (temporary) await rm(temporary, { recursive: true, force: true }); });

function isolatedEnvironment(root: string): NodeJS.ProcessEnv {
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("SCR_") && !key.startsWith("SO_MCP_")));
  return { ...environment, LOCALAPPDATA: root, APPDATA: root, TEMP: root, TMP: root };
}

describe("packaged local MCP entry", () => {
  it.skipIf(process.platform !== "win32")("uses only stdio with isolated protected pairing, then deletes its MCP session and exits on EOF", async () => {
    const server = await localMcpServer(async () => ({ content: [{ type: "text", text: "isolated" }] }));
    const env = isolatedEnvironment(temporary);
    let child: ReturnType<typeof spawn> | undefined;
    try {
      await registerGeminiLocalConnection(server.connection(), env, AbortSignal.timeout(15_000));
      child = spawn(process.execPath, [bundle, "--local-mcp-stdio"], { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      const exit = once(child, "exit");
      let stdout = "", stderr = "";
      child.stdout!.setEncoding("utf8").on("data", (text: string) => { stdout += text; });
      child.stderr!.setEncoding("utf8").on("data", (text: string) => { stderr += text; });
      const send = (id: number, method: string, params: unknown) =>
        child!.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      send(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "isolated-cli-entry", version: "1.0.0" } });
      await expect.poll(() => stdout.includes('"id":1'), { timeout: 15_000 }).toBe(true);
      child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
      send(2, "tools/list", {});
      await expect.poll(() => stdout.includes('"id":2')).toBe(true);
      const messages = stdout.trim().split("\n").map((line) => JSON.parse(line));
      expect(messages.find((message) => message.id === 2)?.result.tools).toHaveLength(1);
      expect(messages.some((message) => message.event === "host.ready")).toBe(false);
      expect(stderr).not.toMatch(/SCR_CONTROL_SESSION_SECRET|runtime-host startup|Bearer/u);
      child.stdin!.end();
      expect(await exit).toEqual([0, null]);
      expect(server.requests.filter((request) => request.method === "DELETE")).toHaveLength(1);
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        child.kill();
        await exited;
      }
      await server.stop();
    }
  }, 30_000);

  it("retains the existing control-host environment requirement outside stdio mode", async () => {
    const child = spawn(process.execPath, [bundle], { env: isolatedEnvironment(temporary), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (text: string) => { stderr += text; });
    const [code] = await once(child, "exit");
    expect(code).toBe(1);
    expect(stderr).toContain("SCR_CONTROL_SESSION_SECRET");
  });
});
