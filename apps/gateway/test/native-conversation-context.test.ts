import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  connectNativeConversationHost, installedAppToolsServer, nativeConversationAvailability,
  nativeConversationContext, nativeConversationContextPath,
} from "../src/native-conversation-context.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "scr-continuation-context-"));
  roots.push(root);
  const environment: NodeJS.ProcessEnv = {
    LOCALAPPDATA: join(root, "local"),
    CODEX_HOME: join(root, "codex"),
    CODEX_APP_TOOLS_PIPE_PATH: "\\\\.\\pipe\\codex-app-tools-11111111-1111-4111-8111-111111111111",
    CODEX_THREAD_ID: "fixture-controller",
    CODEX_APP_TOOLS_CALLER_HOST_ID: "fixture-host",
  };
  return { root, environment, path: nativeConversationContextPath(environment) };
}

describe("local native continuation pairing", () => {
  it("writes only an explicitly invoked local pairing and reads its fixed bounded metadata", async () => {
    const f = await fixture();
    await expect(nativeConversationContext(f.environment)).rejects.toMatchObject({ availability: "unpaired" });
    await expect(connectNativeConversationHost(f.environment)).resolves.toBe(f.path);
    await expect(nativeConversationContext(f.environment)).resolves.toEqual({
      pipePath: f.environment.CODEX_APP_TOOLS_PIPE_PATH,
      callerThreadId: "fixture-controller", callerHostId: "fixture-host",
    });
    const stored = await readFile(f.path, "utf8");
    expect(JSON.parse(stored)).toEqual({ schemaVersion: 1,
      pipePath: f.environment.CODEX_APP_TOOLS_PIPE_PATH, callerThreadId: "fixture-controller", callerHostId: "fixture-host" });
    expect(stored).not.toContain("executable");
  });

  it("does not silently replace a saved controller with current executor environment values", async () => {
    const f = await fixture();
    await connectNativeConversationHost(f.environment);
    const changed = { ...f.environment, CODEX_THREAD_ID: "different-executor" };
    await expect(nativeConversationContext(changed)).resolves.toMatchObject({ callerThreadId: "fixture-controller" });
    await expect(nativeConversationContext(changed, true)).resolves.toMatchObject({ callerThreadId: "different-executor" });
    await expect(readFile(f.path, "utf8")).resolves.toContain("fixture-controller");
  });

  it.each(["malformed", "oversized", "wrong pipe", "executable override"] as const)(
    "keeps %s pairing unpaired without repair or process probing", async kind => {
      const f = await fixture();
      await mkdir(dirname(f.path), { recursive: true });
      const content = kind === "malformed" ? "invalid JSON" : kind === "oversized" ? " ".repeat(4097) : JSON.stringify({
        schemaVersion: 1, pipePath: kind === "wrong pipe" ? "\\\\.\\pipe\\arbitrary-service" : f.environment.CODEX_APP_TOOLS_PIPE_PATH,
        callerThreadId: "fixture-controller", ...(kind === "executable override" ? { executable: "untrusted.exe" } : {}),
      });
      await writeFile(f.path, content);
      await expect(nativeConversationContext(f.environment)).rejects.toMatchObject({ availability: "unpaired" });
      await expect(nativeConversationAvailability(f.environment)).resolves.toBe("unpaired");
      await expect(readFile(f.path, "utf8")).resolves.toBe(content);
    });

  it("rejects a non-executor or arbitrary pipe before creating any pairing", async () => {
    const f = await fixture();
    await expect(connectNativeConversationHost({ ...f.environment, CODEX_THREAD_ID: "" }))
      .rejects.toMatchObject({ availability: "unpaired" });
    await expect(connectNativeConversationHost({ ...f.environment, CODEX_APP_TOOLS_PIPE_PATH: "remote-pipe" }))
      .rejects.toMatchObject({ availability: "unpaired" });
    await expect(readFile(f.path, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("discovers the installed first-party cache numerically and never uses a workspace executable option", async () => {
    const f = await fixture();
    const root = join(f.environment.CODEX_HOME!, "plugins", "cache", "openai-bundled", "codex-app-tools");
    for (const version of ["1.9.0", "1.10.0"]) {
      const directory = join(root, version);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "server.mjs"), "// fixture only\n");
    }
    await expect(installedAppToolsServer(f.environment)).resolves.toBe(join(root, "1.10.0", "server.mjs"));
  });
});
