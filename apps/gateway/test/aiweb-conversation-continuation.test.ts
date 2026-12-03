import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAiwebConversationContinuation } from "../src/aiweb-conversation-continuation.js";
import type {
  AiwebConversationContinuationOptions, AiwebConversationExecution,
} from "../src/aiweb-conversation-continuation.js";
import { chatgptTarget, continuationAttempt } from "./fixtures/conversation-continuation.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture(options: {
  response?: Partial<AiwebConversationExecution>;
  manifest?: (jobId: string) => unknown;
  realManifest?: boolean;
  missingLauncher?: boolean;
  duringExecute?: () => void;
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "scr-continuation-aiweb-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const stateRoot = join(root, "state");
  const environment = { CODEX_HOME: join(root, "codex"), LOCALAPPDATA: join(root, "local"),
    SOVEREIGN_AIWEB_PYTHON: "fixture-python" };
  const launcher = join(environment.CODEX_HOME, "skills", "offloading-to-chatgpt-web", "scripts", "aiweb_gateway.py");
  await mkdir(workspaceRoot, { recursive: true });
  if (!options.missingLauncher) {
    await mkdir(dirname(launcher), { recursive: true });
    await writeFile(launcher, "# isolated placeholder; never executed\n");
  }
  const readManifest = vi.fn(async (jobId: string) => options.manifest?.(jobId) ?? ({
    job_id: jobId, status: "running", conversation_url: "https://chatgpt.com/c/" + chatgptTarget.threadId,
  }));
  const execute = vi.fn<NonNullable<AiwebConversationContinuationOptions["execute"]>>(async (_command, args) => {
    options.duringExecute?.();
    const jobId = args[args.indexOf("--job-id") + 1];
    if (jobId === undefined) throw new Error("Missing job identity");
    if (options.realManifest) {
      const directory = join(environment.LOCALAPPDATA, "Codex", "aiweb-gateway", "jobs", jobId);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "result.manifest.json"), JSON.stringify(await readManifest(jobId)));
    }
    return { code: 0, timedOut: false, stdout: JSON.stringify({
      job_id: jobId, status: "running", model: { actual_state: "observed", actual: "fixture-model" },
    }), ...options.response };
  });
  const adapter = createAiwebConversationContinuation({
    workspaceRoot, stateRoot, model: "fixture-model", environment, execute,
    ...(options.realManifest ? {} : { readManifest }), now: () => new Date("2026-01-01T00:00:00.000Z"),
  });
  return { adapter, execute, readManifest, workspaceRoot, stateRoot, root, launcher };
}

describe("existing-conversation AIWeb continuation", () => {
  it("reuses the existing-chat command and verifies exact model, job and URL", async () => {
    const f = await fixture({ realManifest: true });
    const attempt = continuationAttempt(chatgptTarget);
    const result = await f.adapter.sendOnce(attempt);
    expect(result).toMatchObject({ status: "accepted", transport: "aiweb", receipt: {
      attemptId: attempt.attemptId, target: chatgptTarget, acceptedAt: "2026-01-01T00:00:00.000Z",
      evidence: "aiweb-verified-job-manifest", externalId: expect.stringMatching(/^so-continuation-[0-9a-f]{48}$/u),
    } });
    expect(f.execute).toHaveBeenCalledTimes(1);
    const [command, args, cwd] = f.execute.mock.calls[0]!;
    expect(command).toBe("fixture-python");
    expect(cwd).toBe(f.workspaceRoot);
    expect(args.slice(0, 6)).toEqual([f.launcher, "--brief", "conversation", "send", "--conversation-ref",
      "https://chatgpt.com/c/" + chatgptTarget.threadId]);
    expect(args).not.toContain("create");
    const promptFile = args[args.indexOf("--prompt-file") + 1]!;
    await expect(readFile(promptFile, "utf8")).resolves.toBe(attempt.prompt);
  });

  it("does not replay an existing attempt even if its body changes", async () => {
    const f = await fixture();
    const attempt = continuationAttempt(chatgptTarget);
    await expect(f.adapter.sendOnce(attempt)).resolves.toMatchObject({ status: "accepted" });
    await expect(f.adapter.sendOnce({ ...attempt, prompt: "Changed body under the same identity" }))
      .resolves.toMatchObject({ status: "unknown", transport: "aiweb", externalJobId: expect.any(String) });
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(await readdir(join(f.stateRoot, "aiweb-requests"))).toHaveLength(1);
  });

  it.each([
    ["timeout", { timedOut: true }],
    ["nonzero exit", { code: 1 }],
    ["malformed output", { stdout: "not JSON" }],
    ["unobserved model", { stdout: JSON.stringify({ status: "running", model: { actual_state: "requested", actual: "fixture-model" } }) }],
    ["different model", { stdout: JSON.stringify({ status: "running", model: { actual_state: "observed", actual: "other-model" } }) }],
    ["different response target", { stdout: JSON.stringify({ status: "running", model: { actual_state: "observed", actual: "fixture-model" }, conversation_url: "https://chatgpt.com/c/other" }) }],
    ["excess output", { stdout: "中".repeat(6000) }],
  ] as const)("retains %s as unknown after invocation without replay", async (_label, response) => {
    const f = await fixture({ response });
    const attempt = continuationAttempt(chatgptTarget);
    await expect(f.adapter.sendOnce(attempt)).resolves.toMatchObject({
      status: "unknown", transport: "aiweb", attemptId: "attempt-1", externalJobId: expect.any(String),
    });
    await expect(f.adapter.sendOnce(attempt)).resolves.toMatchObject({ status: "unknown" });
    expect(f.execute).toHaveBeenCalledTimes(1);
  });

  it.each(["job", "conversation", "status"] as const)("rejects a manifest with a different %s", async field => {
    const f = await fixture({ realManifest: true, manifest: jobId => ({
      job_id: field === "job" ? "other-job" : jobId,
      status: field === "status" ? "failed" : "running",
      conversation_url: "https://chatgpt.com/c/" + (field === "conversation" ? "other-conversation" : chatgptTarget.threadId),
    }) });
    await expect(f.adapter.sendOnce(continuationAttempt(chatgptTarget))).resolves.toMatchObject({
      status: "unknown", transport: "aiweb",
    });
    expect(f.execute).toHaveBeenCalledTimes(1);
  });

  it("does not let a stdout path select a different manifest", async () => {
    const f = await fixture({ response: { stdout: JSON.stringify({
      status: "running", model: { actual_state: "observed", actual: "fixture-model" },
      manifest_path: "untrusted-path",
    }) } });
    await expect(f.adapter.sendOnce(continuationAttempt(chatgptTarget))).resolves.toMatchObject({ status: "accepted" });
    expect(f.readManifest).toHaveBeenCalledWith(expect.stringMatching(/^so-continuation-[0-9a-f]{48}$/u));
    expect(f.readManifest).not.toHaveBeenCalledWith("untrusted-path");
  });

  it("does not create or send a fallback for Codex, a host-bound ChatGPT target, or a disabled flag", async () => {
    const f = await fixture();
    await expect(f.adapter.sendOnce(continuationAttempt())).resolves.toMatchObject({ status: "definitelyNotSent" });
    await expect(f.adapter.sendOnce({ ...continuationAttempt(chatgptTarget), target: { ...chatgptTarget, hostId: "host" } }))
      .resolves.toMatchObject({ status: "definitelyNotSent" });
    await expect(f.adapter.sendOnce({ ...continuationAttempt(chatgptTarget), allowAiwebFallback: false }))
      .resolves.toMatchObject({ status: "definitelyNotSent" });
    expect(f.execute).not.toHaveBeenCalled();
    await expect(readdir(f.stateRoot)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reports a missing installed launcher before creating a request", async () => {
    const f = await fixture({ missingLauncher: true });
    await expect(f.adapter.sendOnce(continuationAttempt(chatgptTarget))).resolves.toEqual({
      status: "definitelyNotSent", reason: "unavailable",
    });
    expect(f.execute).not.toHaveBeenCalled();
    await expect(readdir(f.stateRoot)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("never launches for a cancelled attempt, and never replays cancellation during execution", async () => {
    const controller = new AbortController();
    const f = await fixture({ duringExecute: () => { controller.abort(); throw new Error("Execution cancelled"); } });
    await expect(f.adapter.sendOnce(continuationAttempt(chatgptTarget), { signal: AbortSignal.abort() }))
      .resolves.toEqual({ status: "definitelyNotSent", reason: "cancelled" });
    expect(f.execute).not.toHaveBeenCalled();
    await expect(f.adapter.sendOnce(continuationAttempt(chatgptTarget), { signal: controller.signal }))
      .resolves.toMatchObject({ status: "unknown" });
    expect(f.execute.mock.calls[0]?.[3]?.signal).toBe(controller.signal);
    await expect(f.adapter.sendOnce(continuationAttempt(chatgptTarget))).resolves.toMatchObject({ status: "unknown" });
    expect(f.execute).toHaveBeenCalledTimes(1);
  });

  it("requires an exact trusted model and absolute workspace/state paths at construction", async () => {
    const f = await fixture();
    expect(() => createAiwebConversationContinuation({
      workspaceRoot: f.workspaceRoot, stateRoot: f.stateRoot, model: "",
    })).toThrow(/exact model/u);
    expect(() => createAiwebConversationContinuation({
      workspaceRoot: "relative", stateRoot: f.stateRoot, model: "fixture-model",
    })).toThrow(/absolute paths/u);
  });
});
