import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { requestModel } from "../src/model-connection.js";

it("lists models and returns text through authenticated Runtime framing using loopback HTTP", async () => {
  const calls: string[] = [];
  const server = createServer(async (req, res) => {
    calls.push(req.url!);
    expect(req.headers.authorization).toBe("Bearer fixture-only");
    let body = "";
    for await (const part of req) body += part;
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/v1beta/openai/models") res.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
    else {
      expect(JSON.parse(body)).toEqual({ model: "fixture-model", messages: [{ role: "user", content: "hello" }], stream: false });
      res.end(JSON.stringify({ choices: [{ message: { content: "loopback says hello" } }] }));
    }
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const address = server.address() as { port: number };
  const env = { ...process.env, SCR_MODEL_BASE_URL: `http://localhost:${address.port}/v1beta/openai/`, SCR_MODEL_API_KEY: "fixture-only" };
  const profile = await mkdtemp(resolve(".sovereign/scratch/model-connection-"));
  const session = randomBytes(32).toString("base64url");
  const child = spawn(process.execPath, [resolve("apps/runtime-host/dist/bundle/runtime-host.cjs")], {
    windowsHide: true, env: { ...env, SCR_CONTROL_SESSION_SECRET: session, SCR_CONTROL_USER_DATA_PATH: profile,
      SCR_CONTROL_PARENT_PID: String(process.pid), SCR_CONTROL_NATIVE_AGENT_PATH: resolve("apps/desktop/native/bin/SovereignNativeAgent.exe") },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const closed = new Promise<void>(r => child.once("close", () => r()));
  let buffer = "";
  let ready!: () => void;
  const readyPromise = new Promise<void>(r => { ready = r; });
  const pending = new Map<string, (value: any) => void>();
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    buffer += chunk;
    while (buffer.includes("\n")) {
      const end = buffer.indexOf("\n"), line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      expect(message.session).toBe(session);
      if (message.event === "host.ready") ready();
      if (message.kind === "response") pending.get(message.id)?.(message);
    }
  });
  const request = (method: string, params = {}) => new Promise<any>(r => {
    const id = String(pending.size); pending.set(id, r);
    child.stdin.write(JSON.stringify({ v: 1, session, kind: "request", id, method, params }) + "\n");
  });
  try {
    await readyPromise;
    expect(await request("model.list")).toMatchObject({ ok: true, result: { models: [{ id: "fixture-model" }] } });
    expect(await request("model.text", { model: "fixture-model", text: "hello" })).toMatchObject({ ok: true, result: { text: "loopback says hello" } });
    await expect(requestModel("model.list", {}, { SCR_MODEL_BASE_URL: "http://example.test/v1" })).rejects.toThrow("HTTPS");
    expect((await request("model.text", { model: "fixture-model", text: "hello", tools: [] })).ok).toBe(false);
    expect(calls).toEqual(["/v1beta/openai/models", "/v1beta/openai/chat/completions"]);
    expect(await request("shutdown")).toMatchObject({ ok: true });
    await closed;
  } finally {
    if (child.exitCode === null) { child.kill(); await closed; }
    await new Promise<void>(r => server.close(() => r()));
    await rm(profile, { recursive: true, force: true });
  }
});
