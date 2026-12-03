import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  sameContinuationTarget, unknownContinuationResult, validContinuationAttempt,
  validContinuationIdentifier, validContinuationTarget,
} from "./conversation-continuation.js";
import type {
  ConversationActivity, ConversationContinuationAttempt, ConversationContinuationInspection,
  ConversationContinuationListOptions, ConversationContinuationOptions, ConversationContinuationResult,
  ConversationContinuationTarget, ConversationContinuationTargetEntry, ConversationContinuationTargetPage,
  NativeConversationAvailability, NativeConversationContinuationProvider,
} from "./conversation-continuation.js";
import {
  installedAppToolsServer, nativeConversationAvailability, nativeConversationContext,
} from "./native-conversation-context.js";

type NativeTool = "list_threads" | "read_thread" | "send_message_to_thread";
export interface NativeAppToolsCallResult {
  readonly isError?: boolean;
  readonly structuredContent?: unknown;
  readonly content?: readonly { readonly type: string; readonly text?: string }[];
}
export interface NativeAppToolsSession {
  /** Verified local executor metadata. Never supplied by a remote Task input. */
  readonly routingContext?: { readonly caller: ConversationContinuationTargetEntry; readonly hostExplicit: boolean };
  call(name: NativeTool, input: Readonly<Record<string, unknown>>, options?: ConversationContinuationOptions):
    Promise<NativeAppToolsCallResult>;
  close(): Promise<void>;
}
export interface NativeConversationAppToolsOptions {
  readonly environment?: NodeJS.ProcessEnv;
  readonly executorOnly?: boolean;
  /** Trusted test/composition seams; not MCP inputs. */
  readonly availability?: () => Promise<NativeConversationAvailability>;
  readonly openSession?: (options?: ConversationContinuationOptions) => Promise<NativeAppToolsSession>;
  readonly now?: () => Date;
}
const NATIVE_TOOLS: readonly NativeTool[] = ["list_threads", "read_thread", "send_message_to_thread"];

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}
function body(result: NativeAppToolsCallResult): Record<string, unknown> | undefined {
  if (result.isError) return undefined;
  if (result.structuredContent !== undefined) return object(result.structuredContent);
  const text = result.content?.filter(item => item.type === "text").map(item => item.text ?? "").join("\n") ?? "";
  if (Buffer.byteLength(text, "utf8") > 65_536) return undefined;
  try { return object(JSON.parse(text)); } catch { return undefined; }
}
function activity(status: unknown): ConversationActivity {
  const value = typeof status === "string" ? status : object(status)?.type;
  if (value === "idle") return "idle";
  if (value === "interrupted") return "interrupted";
  if (["active", "running", "busy", "inProgress", "in_progress", "queued", "streaming"].includes(String(value))) return "busy";
  // notLoaded alone is not completion; observeTarget checks the latest turn twice.
  return "unknown";
}
function entry(value: unknown, kind: ConversationContinuationTarget["kind"]):
  ConversationContinuationTargetEntry | undefined {
  const thread = object(value);
  if (thread === undefined || thread.kind !== kind || !validContinuationIdentifier(thread.id)) return undefined;
  // Official list_threads treats ChatGPT as a local desktop conversation and
  // requires hostId to be omitted. Codex always needs an explicit returned host.
  let hostId: string | null;
  if (kind === "chatgpt") {
    if (thread.hostId !== undefined && thread.hostId !== null) return undefined;
    hostId = null;
  } else {
    if (!validContinuationIdentifier(thread.hostId)) return undefined;
    hostId = thread.hostId;
  }
  return {
    target: { kind, threadId: thread.id, hostId },
    title: typeof thread.title === "string" ? thread.title.slice(0, 1024) : "",
    activity: activity(thread.status),
  };
}
function inspection(target: ConversationContinuationTarget, native: NativeConversationAvailability,
  data?: Record<string, unknown>): ConversationContinuationInspection {
  const found = entry(data?.thread, target.kind);
  const verified = found !== undefined && sameContinuationTarget(target, found.target);
  return { target: { ...target }, native, verified, activity: verified ? found.activity : "unknown",
    ...(!verified && native === "ready" ? { reason: "Native metadata did not verify the bound target" } : {}) };
}
function exactRouteSupported(session: NativeAppToolsSession, target: ConversationContinuationTarget): boolean {
  const context = session.routingContext;
  if (context === undefined || target.kind !== "codex" || target.hostId === null ||
      context.caller.target.kind !== "codex" || context.caller.target.hostId === null) return false;
  // The official host may redirect another same-host target to a caller's fork.
  // Equal source/target IDs or an explicitly different host cannot enter that branch.
  return sameContinuationTarget(target, context.caller.target) ||
    (context.hostExplicit && target.hostId !== context.caller.target.hostId);
}
const UNSUPPORTED_ROUTE = "This native pairing cannot prove exact routing to this target. Pair from the original Codex conversation, or use an explicitly different verified host.";
const CHATGPT_FALLBACK_ONLY = "Verified ChatGPT conversation; this pairing does not support native sending. AIWeb requires explicit fallback binding and proof that the desktop is not running.";

function reportedSendTargetMatches(result: NativeAppToolsCallResult, target: ConversationContinuationTarget): boolean {
  const value = body(result);
  if (value === undefined) return false;
  const thread = object(value.thread);
  if (value.threadId !== undefined && value.threadId !== target.threadId) return false;
  if (thread !== undefined) {
    if (thread.id !== target.threadId) return false;
    if (thread.kind !== undefined && thread.kind !== target.kind) return false;
    if (thread.hostId !== undefined && thread.hostId !== target.hostId) return false;
  }
  return (value.threadId === target.threadId || thread?.id === target.threadId) &&
    (value.hostId === undefined || value.hostId === target.hostId) &&
    (value.kind === undefined || value.kind === target.kind);
}

/** Opens only the existing first-party adapter. No app launch, repair, new chat or CLI daemon. */
async function openNativeSession(options: NativeConversationAppToolsOptions,
  request?: ConversationContinuationOptions): Promise<NativeAppToolsSession> {
  const environment = options.environment ?? process.env;
  const context = await nativeConversationContext(environment, options.executorOnly);
  const server = await installedAppToolsServer(environment);
  const client = new Client({ name: "sovereign-conversation-continuation", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath, args: [server], stderr: "pipe",
    env: { ...getDefaultEnvironment(), CODEX_APP_TOOLS_PIPE_PATH: context.pipePath,
      ...(context.callerHostId === undefined ? {} : { CODEX_APP_TOOLS_CALLER_HOST_ID: context.callerHostId }) },
  });
  try {
    await client.connect(transport, { timeout: 5000, ...request });
    transport.stderr?.on("data", () => undefined); // Drain without printing local diagnostics.
    const catalog = await client.listTools(undefined, { timeout: 5000, ...request });
    if (!NATIVE_TOOLS.every(name => catalog.tools.some(tool => tool.name === name))) throw new Error("Unsupported native catalog");
    const read = catalog.tools.find(tool => tool.name === "read_thread");
    if (object(read?.inputSchema.properties)?.includeTurns === undefined) {
      throw new Error("Metadata-only reads are not supported by this host");
    }
    const call: NativeAppToolsSession["call"] = async (name, input, callOptions) => {
      if (!NATIVE_TOOLS.includes(name)) throw new Error("Unsupported native operation");
      return await client.callTool({ name, arguments: { ...input },
        _meta: { "openai/threadId": context.callerThreadId } }, undefined,
      { timeout: name === "send_message_to_thread" ? 30_000 : 8000, ...callOptions }) as NativeAppToolsCallResult;
    };
    const caller = entry(body(await call("read_thread", { threadId: context.callerThreadId,
      ...(context.callerHostId === undefined ? {} : { hostId: context.callerHostId }),
      includeTurns: false, includeOutputs: false, maxOutputCharsPerItem: 0,
    }, request))?.thread, "codex");
    if (caller === undefined || caller.target.threadId !== context.callerThreadId ||
        (context.callerHostId !== undefined && caller.target.hostId !== context.callerHostId)) {
      throw new Error("Native metadata did not verify the paired executor context");
    }
    return { call, routingContext: Object.freeze({ hostExplicit: context.callerHostId !== undefined,
      caller: Object.freeze({ ...caller, target: Object.freeze({ ...caller.target }) }) }),
      async close() { await client.close(); },
    };
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  }
}

/** Safe local setup check: catalog and paired caller metadata, no turns or message send. */
export async function verifyNativeConversationCapabilities(
  environment: NodeJS.ProcessEnv = process.env, executorOnly = true,
): Promise<void> {
  const session = await openNativeSession({ environment, executorOnly });
  await session.close();
}

export function createNativeConversationAppTools(options: NativeConversationAppToolsOptions = {}):
  NativeConversationContinuationProvider {
  const available = options.availability ?? (() =>
    nativeConversationAvailability(options.environment ?? process.env, options.executorOnly));
  const open = options.openSession ?? (request => openNativeSession(options, request));
  const now = options.now ?? (() => new Date());

  async function inspectTarget(target: ConversationContinuationTarget, request?: ConversationContinuationOptions):
    Promise<ConversationContinuationInspection> {
    let session: NativeAppToolsSession | undefined;
    try {
      if (!validContinuationTarget(target) || request?.signal?.aborted) return inspection(target, "unknown");
      const state = await available();
      if (state !== "ready") return inspection(target, state);
      session = await open(request);
      return await observeTarget(session, target, request);
    } catch { return inspection(target, "unknown"); }
    finally { await session?.close().catch(() => undefined); }
  }

  async function listTargets(kind: ConversationContinuationTarget["kind"],
    request: ConversationContinuationListOptions = {}): Promise<ConversationContinuationTargetPage> {
    let session: NativeAppToolsSession | undefined;
    try {
      if ((kind !== "chatgpt" && kind !== "codex") || request.signal?.aborted ||
          (kind === "chatgpt" && request.hostId !== undefined) ||
          (request.hostId !== undefined && !validContinuationIdentifier(request.hostId)) ||
          (request.cursor !== undefined && (typeof request.cursor !== "string" || request.cursor.length > 8192)) ||
          (request.limit !== undefined && (!Number.isInteger(request.limit) || request.limit < 1 || request.limit > 50))) {
        return { native: "unknown", targets: [], nextCursor: null, reason: "Invalid target discovery request" };
      }
      const state = await available();
      if (state !== "ready") return { native: state, targets: [], nextCursor: null };
      session = await open(request);
      if (session.routingContext === undefined && kind === "codex") {
        return { native: "ready", targets: [], nextCursor: null, reason: UNSUPPORTED_ROUTE };
      }
      const result = await session.call("list_threads", { mode: "history", source: kind, limit: request.limit ?? 20,
        ...(request.hostId === undefined ? {} : { hostId: request.hostId }),
        ...(request.cursor === undefined ? {} : { cursor: request.cursor }) }, request);
      const data = body(result);
      if (data === undefined || !Array.isArray(data.threads)) throw new Error("Unrecognized native listing");
      const candidates = data.threads.slice(0, request.limit ?? 20).map(value => entry(value, kind))
        .filter((value): value is ConversationContinuationTargetEntry => value !== undefined &&
          (request.hostId === undefined || value.target.hostId === request.hostId));
      const nextCursor = typeof data.nextCursor === "string" && data.nextCursor.length <= 8192 ? data.nextCursor : null;
      if (kind === "chatgpt") {
        const targets = await verifiedChatTargets(session, candidates, request);
        return { native: "ready", targets, nextCursor, reason: targets.length > 0 ? CHATGPT_FALLBACK_ONLY :
          "No ChatGPT conversation identity was verified; no fallback target can be bound." };
      }
      const targets = candidates.filter(value => exactRouteSupported(session!, value.target));
      const caller = session.routingContext!.caller;
      if (request.cursor === undefined && targets.length < (request.limit ?? 20) &&
          (request.hostId === undefined || caller.target.hostId === request.hostId) &&
          !targets.some(value => sameContinuationTarget(value.target, caller.target))) targets.unshift(caller);
      return { native: "ready", targets, nextCursor };
    } catch { return { native: "unknown", targets: [], nextCursor: null, reason: "Target discovery unavailable" }; }
    finally { await session?.close().catch(() => undefined); }
  }

  async function sendOnce(input: ConversationContinuationAttempt, request?: ConversationContinuationOptions):
    Promise<ConversationContinuationResult> {
    if (!validContinuationAttempt(input)) return { status: "definitelyNotSent", reason: "invalid-attempt" };
    const attempt = { ...input, target: { ...input.target } };
    let session: NativeAppToolsSession | undefined;
    let invoked = false;
    try {
      if (request?.signal?.aborted) return { status: "definitelyNotSent", reason: "cancelled" };
      const state = await available();
      if (state !== "ready") return { status: "definitelyNotSent", reason: state === "unknown" ? "unavailable" : state };
      session = await open(request);
      const checked = await observeTarget(session, attempt.target, request);
      if (checked.routeSupported === false) return { status: "definitelyNotSent", reason: "unsupported" };
      if (!checked.verified) return { status: "definitelyNotSent", reason: "target-mismatch" };
      if (checked.activity !== "idle") return { status: "definitelyNotSent",
        reason: checked.activity === "unknown" ? "unavailable" : checked.activity };
      if (request?.signal?.aborted) return { status: "definitelyNotSent", reason: "cancelled" };
      invoked = true;
      const result = await session.call("send_message_to_thread", {
        threadId: attempt.target.threadId, prompt: attempt.prompt,
        ...(attempt.target.hostId === null ? {} : { hostId: attempt.target.hostId }),
      }, request);
      if (result.isError !== false || !reportedSendTargetMatches(result, attempt.target)) {
        return unknownContinuationResult(attempt, "native", "Native send did not return explicit success for the verified target");
      }
      return { status: "accepted", transport: "native", receipt: {
        attemptId: attempt.attemptId, target: { ...attempt.target }, acceptedAt: now().toISOString(),
        evidence: "native-verified-target-tool-success",
      } };
    } catch {
      return invoked ? unknownContinuationResult(attempt, "native", "Native send outcome is unknown; do not replay") :
        { status: "definitelyNotSent", reason: request?.signal?.aborted ? "cancelled" : "unavailable" };
    } finally { await session?.close().catch(() => undefined); }
  }
  return { inspectTarget, listTargets, sendOnce };
}

async function readTarget(session: NativeAppToolsSession, target: ConversationContinuationTarget,
  options?: ConversationContinuationOptions): Promise<NativeAppToolsCallResult> {
  return await session.call("read_thread", {
    threadId: target.threadId,
    ...(target.hostId === null ? {} : { hostId: target.hostId }),
    includeTurns: false, includeOutputs: false, maxOutputCharsPerItem: 0,
  }, options);
}


async function verifiedChatTargets(session: NativeAppToolsSession,
  candidates: readonly ConversationContinuationTargetEntry[], options: ConversationContinuationOptions):
  Promise<ConversationContinuationTargetEntry[]> {
  const verified: ConversationContinuationTargetEntry[] = [];
  const signal = AbortSignal.any([AbortSignal.timeout(8000), ...(options.signal === undefined ? [] : [options.signal])]);
  for (let start = 0; start < candidates.length; start += 4) {
    signal.throwIfAborted();
    const batch = await Promise.allSettled(candidates.slice(start, start + 4).map(async candidate => {
      const data = body(await readTarget(session, candidate.target, { signal }));
      const observed = entry(data?.thread, "chatgpt");
      return observed !== undefined && sameContinuationTarget(candidate.target, observed.target)
        ? { ...observed, nativeRouteSupported: false } : undefined;
    }));
    for (const result of batch) {
      if (result.status !== "fulfilled") continue;
      const candidate = result.value;
      if (candidate !== undefined && !verified.some(value => sameContinuationTarget(value.target, candidate.target))) {
        verified.push(candidate);
      }
    }
  }
  return verified;
}

function completionCandidate(target: ConversationContinuationTarget, data: Record<string, unknown> | undefined): boolean {
  const status = object(data?.thread)?.status;
  const type = typeof status === "string" ? status : object(status)?.type;
  return type === "idle" || (target.kind === "codex" && type === "notLoaded");
}

async function observeTarget(session: NativeAppToolsSession, target: ConversationContinuationTarget,
  options?: ConversationContinuationOptions): Promise<ConversationContinuationInspection> {
  if (target.kind === "chatgpt") {
    const identity = inspection(target, "ready", body(await readTarget(session, target, options)));
    return { ...identity, routeSupported: false,
      ...(identity.verified ? { reason: CHATGPT_FALLBACK_ONLY } : {}) };
  }
  if (!exactRouteSupported(session, target)) return { target: { ...target }, native: "ready",
    verified: false, routeSupported: false, activity: "unknown", reason: UNSUPPORTED_ROUTE };
  const data = body(await readTarget(session, target, options));
  const first = { ...inspection(target, "ready", data), routeSupported: true };
  if (!first.verified || !completionCandidate(target, data)) return first;
  // The installed host resumes unloaded Codex threads itself. Neither idle nor
  // notLoaded proves completion: require the same completed latest turn twice
  // within this sending connection. The host exposes no atomic expected-turn guard.
  let previousTurnId: string | undefined;
  let current = first;
  for (let check = 0; check < 2; check++) {
    const summary = body(await session.call("read_thread", {
      threadId: target.threadId,
      ...(target.hostId === null ? {} : { hostId: target.hostId }),
      includeTurns: true, turnLimit: 1, itemLimit: 1, includeOutputs: false, maxOutputCharsPerItem: 0,
    }, options));
    current = { ...inspection(target, "ready", summary), routeSupported: true };
    if (!current.verified || !completionCandidate(target, summary)) return current;
    const turns = summary?.turns;
    const latest = Array.isArray(turns) && turns.length === 1 ? object(turns[0]) : undefined;
    if (object(summary?.page)?.order !== "newest_first" || !validContinuationIdentifier(latest?.id)) {
      return { ...current, activity: "unknown", reason: "The latest turn has no verified completion identity" };
    }
    if (latest?.status !== "completed") {
      const observed = activity(latest?.status);
      return { ...current, activity: observed === "idle" ? "unknown" : observed,
        reason: "The latest turn is not verified complete" };
    }
    if (previousTurnId !== undefined && previousTurnId !== latest.id) {
      return { ...current, activity: "unknown", reason: "The latest turn changed during native preflight" };
    }
    previousTurnId = latest.id;
  }
  return { ...current, activity: "idle" };
}
