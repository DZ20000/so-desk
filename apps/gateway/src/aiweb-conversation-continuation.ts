import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdir, open, readFile, realpath, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { validContinuationAttempt } from "./conversation-continuation.js";
import type {
  ConversationContinuationAttempt, ConversationContinuationOptions, ConversationContinuationResult,
  ConversationContinuationSender,
} from "./conversation-continuation.js";

export interface AiwebConversationExecution {
  readonly code: number;
  readonly stdout: string;
  readonly timedOut: boolean;
}
export interface AiwebConversationContinuationOptions {
  readonly workspaceRoot: string;
  readonly stateRoot: string;
  /** Explicit exact model from trusted local configuration; no silent default/downgrade. */
  readonly model: string;
  readonly environment?: NodeJS.ProcessEnv;
  /** Isolated test/composition seams. Production uses the existing installed AIWeb CLI. */
  readonly execute?: (executable: string, args: readonly string[], cwd: string,
    options?: ConversationContinuationOptions) => Promise<AiwebConversationExecution>;
  readonly readManifest?: (jobId: string) => Promise<unknown>;
  readonly now?: () => Date;
}
const MAX_OUTPUT_BYTES = 16_384;
const MODEL = /^[0-9a-z][0-9a-z ._-]{1,40}$/iu;
const CHATGPT_ID = /^[a-f0-9-]{32,64}$/iu;
const ACCEPTED = new Set(["running", "complete"]);

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

async function executeGateway(executable: string, args: readonly string[], cwd: string,
  options?: ConversationContinuationOptions): Promise<AiwebConversationExecution> {
  if (options?.signal?.aborted) return { code: 1, stdout: "", timedOut: true };
  return await new Promise(resolveResult => {
    let stdout = "";
    let bytes = 0;
    let timedOut = false;
    let finished = false;
    const child = spawn(executable, [...args], { cwd, shell: false, windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"] });
    const finish = (code: number): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", stop);
      resolveResult({ code, stdout, timedOut });
    };
    const stop = (): void => { timedOut = true; child.kill(); finish(1); };
    const timer = setTimeout(stop, 130_000);
    options?.signal?.addEventListener("abort", stop, { once: true });
    child.stdout?.on("data", (chunk: Buffer) => {
      bytes += chunk.byteLength;
      if (bytes > MAX_OUTPUT_BYTES) { stop(); return; }
      stdout += chunk.toString("utf8");
    });
    child.stderr?.resume(); // Do not expose prompts, accounts or CLI diagnostics.
    child.once("error", () => finish(1));
    child.once("close", code => finish(code ?? 1));
    if (options?.signal?.aborted) stop();
  });
}

async function localManifest(jobId: string, environment: NodeJS.ProcessEnv): Promise<unknown> {
  const root = join(environment.LOCALAPPDATA ?? join(environment.USERPROFILE ?? homedir(), "AppData", "Local"),
    "Codex", "aiweb-gateway", "jobs");
  const actualRoot = await realpath(root);
  const directory = await realpath(join(root, jobId));
  if (!directory.toLowerCase().startsWith((actualRoot + sep).toLowerCase())) throw new Error("Invalid AIWeb job directory");
  const path = join(directory, "result.manifest.json");
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_OUTPUT_BYTES) throw new Error("Invalid AIWeb manifest");
  const text = await readFile(path, "utf8");
  if (Buffer.byteLength(text, "utf8") > MAX_OUTPUT_BYTES) throw new Error("Invalid AIWeb manifest");
  return JSON.parse(text) as unknown;
}

/**
 * Reuses AIWeb's existing-chat command. The outer provider must first prove that
 * the native desktop is not running and that this exact binding permits fallback.
 * No create-chat route, bridge, queue or phone-service configuration is imported.
 */
export function createAiwebConversationContinuation(options: AiwebConversationContinuationOptions):
  ConversationContinuationSender {
  if (!isAbsolute(options.workspaceRoot) || !isAbsolute(options.stateRoot) || !MODEL.test(options.model)) {
    throw new Error("AIWeb continuation requires trusted absolute paths and an explicit exact model");
  }
  const modelName = options.model;
  const workspaceRoot = resolve(options.workspaceRoot);
  const stateRoot = resolve(options.stateRoot);
  const environment = options.environment ?? process.env;
  const execute = options.execute ?? executeGateway;
  const readManifest = options.readManifest ?? (jobId => localManifest(jobId, environment));
  const now = options.now ?? (() => new Date());
  const launcher = join(environment.CODEX_HOME ?? join(environment.USERPROFILE ?? homedir(), ".codex"),
    "skills", "offloading-to-chatgpt-web", "scripts", "aiweb_gateway.py");

  return {
    async sendOnce(input: ConversationContinuationAttempt, request?: ConversationContinuationOptions):
      Promise<ConversationContinuationResult> {
      if (!validContinuationAttempt(input)) return { status: "definitelyNotSent", reason: "invalid-attempt" };
      const attempt = Object.freeze({ ...input, target: Object.freeze({ ...input.target }) });
      if (!attempt.allowAiwebFallback || attempt.target.kind !== "chatgpt" || attempt.target.hostId !== null ||
          !CHATGPT_ID.test(attempt.target.threadId)) return { status: "definitelyNotSent", reason: "unsupported" };
      if (request?.signal?.aborted) return { status: "definitelyNotSent", reason: "cancelled" };
      // Stable correlation; changing the body cannot bypass an existing request file.
      const digest = createHash("sha256").update(JSON.stringify([
        attempt.attemptId, attempt.taskId, attempt.userMessageId, attempt.bindingGeneration, attempt.target,
      ])).digest("hex");
      const jobId = "so-continuation-" + digest.slice(0, 48);
      const directory = join(stateRoot, "aiweb-requests");
      const promptFile = join(directory, jobId + ".txt");
      const url = "https://chatgpt.com/c/" + attempt.target.threadId;
      let created = false;
      let invoked = false;
      try {
        await access(launcher, constants.R_OK);
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const actualState = await realpath(stateRoot);
        const actualDirectory = await realpath(directory);
        const stat = await lstat(directory);
        if (!stat.isDirectory() || stat.isSymbolicLink() ||
            !actualDirectory.toLowerCase().startsWith((actualState + sep).toLowerCase())) throw new Error("Invalid request directory");
        const handle = await open(promptFile, "wx", 0o600);
        created = true;
        try { await handle.writeFile(attempt.prompt, "utf8"); await handle.sync(); }
        finally { await handle.close(); }
        if (request?.signal?.aborted) {
          await rm(promptFile, { force: true });
          return { status: "definitelyNotSent", reason: "cancelled" };
        }
        invoked = true;
        const result = await execute(environment.SOVEREIGN_AIWEB_PYTHON ?? "python",
          [launcher, "--brief", "conversation", "send", "--conversation-ref", url,
            "--model", modelName, "--prompt-file", promptFile, "--job-id", jobId, "--workspace", workspaceRoot],
          workspaceRoot, request);
        if (result.timedOut || result.code !== 0 || Buffer.byteLength(result.stdout, "utf8") > MAX_OUTPUT_BYTES) {
          return unknown(jobId, attempt);
        }
        const response = object(JSON.parse(result.stdout));
        const model = object(response?.model);
        if (response === undefined || !ACCEPTED.has(String(response.status)) ||
            (response.job_id !== undefined && response.job_id !== jobId) ||
            (response.conversation_url !== undefined && response.conversation_url !== url) ||
            model?.actual_state !== "observed" || model.actual !== modelName) return unknown(jobId, attempt);
        const manifest = object(await readManifest(jobId));
        if (manifest === undefined || manifest.job_id !== jobId || !ACCEPTED.has(String(manifest.status)) ||
            manifest.conversation_url !== url) return unknown(jobId, attempt);
        return { status: "accepted", transport: "aiweb", receipt: {
          attemptId: attempt.attemptId, target: { ...attempt.target }, acceptedAt: now().toISOString(),
          evidence: "aiweb-verified-job-manifest", externalId: jobId,
        } };
      } catch (error) {
        if (invoked || (error as NodeJS.ErrnoException).code === "EEXIST") return unknown(jobId, attempt);
        if (created) await rm(promptFile, { force: true }).catch(() => undefined);
        return { status: "definitelyNotSent", reason: request?.signal?.aborted ? "cancelled" : "unavailable" };
      }
    },
  };
}

function unknown(jobId: string, attempt: ConversationContinuationAttempt): ConversationContinuationResult {
  return { status: "unknown", transport: "aiweb", attemptId: attempt.attemptId, reason: "AIWeb outcome is unknown; do not replay",
    externalJobId: jobId };
}
