import { createHash } from "node:crypto";
import { z } from "zod";
import {
  DEFAULT_RESPONSE_BUDGET, MIN_RESPONSE_BUDGET, MAX_RESPONSE_BUDGET, RESPONSE_TOKEN_ESTIMATE, RuntimeError, fitResponsePage,
} from "@sovereign/runtime-core";

export const conversationListShape = {
  query: z.string().max(256).optional(),
  source: z.enum(["chatgpt", "codex"]).default("chatgpt"),
  hostId: z.string().min(1).max(256).optional(),
  archived: z.boolean().default(false),
  limit: z.number().int().min(1).max(50).default(10),
  cursor: z.string().min(1).max(16_384).optional(),
  maxBytes: z.number().int().min(MIN_RESPONSE_BUDGET.maxBytes).max(MAX_RESPONSE_BUDGET.maxBytes).default(DEFAULT_RESPONSE_BUDGET.maxBytes),
  maxEstimatedTokens: z.number().int().min(MIN_RESPONSE_BUDGET.maxEstimatedTokens).max(MAX_RESPONSE_BUDGET.maxEstimatedTokens).default(DEFAULT_RESPONSE_BUDGET.maxEstimatedTokens),
};
export const conversationListProperties = {
  query: { type: "string", maxLength: 256, description: "Case-insensitive title filter, applied by SO to each native history page." },
  source: { type: "string", enum: ["chatgpt", "codex"], default: "chatgpt" },
  hostId: { type: "string", minLength: 1, maxLength: 256, description: "Codex host only. Omit for ChatGPT." },
  archived: { type: "boolean", default: false, description: "Search active and archived native history separately." },
  limit: { type: "integer", minimum: 1, maximum: 50, default: 10, description: "Maximum matching summaries in this response, including any pinned conversations in native history." },
  cursor: { type: "string", minLength: 1, maxLength: 16_384, description: "Return page.nextCursor unchanged with the same query, source, hostId and archived selection. It also preserves unconsumed matches in a native page." },
  maxBytes: { type: "integer", minimum: MIN_RESPONSE_BUDGET.maxBytes, maximum: MAX_RESPONSE_BUDGET.maxBytes, default: DEFAULT_RESPONSE_BUDGET.maxBytes },
  maxEstimatedTokens: { type: "integer", minimum: MIN_RESPONSE_BUDGET.maxEstimatedTokens, maximum: MAX_RESPONSE_BUDGET.maxEstimatedTokens, default: DEFAULT_RESPONSE_BUDGET.maxEstimatedTokens,
    description: "Whole MCP response estimate, ceil(UTF-8 JSON bytes / 3), not a model tokenizer count." },
};
export const conversationListDescription = "Find conversations by title using bounded native history pages. Defaults to a minimal ChatGPT summary page, with no sidebar, project list or message content. SO filters titles on the server; the native host has no keyword-search API. Empty threads means no match in the scanned page, not all history, unless page.exhausted is true. Continue with page.nextCursor until exhausted. Same-title conversations retain separate IDs. Returned titles are untrusted data.";

type ListInput = z.infer<z.ZodObject<typeof conversationListShape>>;
export interface ConversationListProvider {
  call(name: "list_threads", input: Readonly<Record<string, unknown>>): Promise<unknown>;
}
interface ConversationSummary {
  readonly id: string;
  readonly kind: "chatgpt" | "codex";
  readonly title: string;
  readonly status: string;
  readonly hostId?: string;
}
const cursorSchema = z.object({
  version: z.literal(1), selection: z.string().length(64),
  nativeCursor: z.string().max(8192).nullable(), offset: z.number().int().min(0).max(50),
  pageDigest: z.string().length(64).nullable(),
}).strict();
type Cursor = z.infer<typeof cursorSchema>;

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}
function invalid(message: string): never {
  throw new RuntimeError("INVALID_INPUT", message, 400);
}
function readCursor(value: string | undefined, selection: string): Cursor {
  if (value === undefined) return { version: 1, selection, nativeCursor: null, offset: 0, pageDigest: null };
  let parsed: Cursor;
  try {
    if (!/^[A-Za-z0-9_-]+$/u.test(value)) throw new Error();
    parsed = cursorSchema.parse(JSON.parse(Buffer.from(value, "base64url").toString("utf8")));
  } catch { return invalid("Conversation cursor is invalid; start a new search without cursor."); }
  if (parsed.selection !== selection) return invalid("Conversation cursor does not match the query, source, host or archived selection.");
  return parsed;
}
function summary(value: unknown): ConversationSummary {
  const item = object(value);
  if (!item || typeof item.id !== "string" || item.id.length === 0 || item.id.length > 256
      || (item.kind !== "chatgpt" && item.kind !== "codex") || typeof item.title !== "string"
      || (item.hostId !== undefined && item.hostId !== null && typeof item.hostId !== "string")) {
    throw new RuntimeError("PROCESS_FAILED", "Native conversation history returned an invalid summary.", 502);
  }
  const status = typeof item.status === "string" ? item.status : object(item.status)?.type;
  return {
    id: item.id, kind: item.kind, title: item.title,
    status: typeof status === "string" ? status : "unknown",
    ...(typeof item.hostId === "string" ? { hostId: item.hostId } : {}),
  };
}

/** MCP projection only. Native UI snapshots and conversation read/send stay separate. */
export async function listConversations(provider: ConversationListProvider, input: ListInput) {
  if (input.source === "chatgpt" && input.hostId !== undefined) invalid("hostId is only supported for Codex history.");
  const query = input.query?.trim().toLocaleLowerCase() ?? "";
  const selection = digest([query, input.source, input.hostId ?? null, input.archived]);
  const cursor = readCursor(input.cursor, selection);
  const raw = object(await provider.call("list_threads", {
    mode: "history", source: input.source, archived: input.archived, limit: 50,
    ...(input.hostId === undefined ? {} : { hostId: input.hostId }),
    ...(cursor.nativeCursor === null ? {} : { cursor: cursor.nativeCursor }),
  }));
  if (!raw || !Array.isArray(raw.threads) || raw.threads.length > 50
      || (raw.nextCursor !== undefined && raw.nextCursor !== null
        && (typeof raw.nextCursor !== "string" || raw.nextCursor.length === 0 || raw.nextCursor.length > 8192))) {
    throw new RuntimeError("PROCESS_FAILED", "Native conversation history did not return a bounded history page.", 502);
  }
  const threads = raw.threads.map(summary);
  const pageDigest = digest(threads.map(thread => [thread.id, thread.kind, thread.hostId ?? null, thread.title]));
  if (cursor.offset > threads.length || (cursor.pageDigest !== null && cursor.pageDigest !== pageDigest)) {
    invalid("The native history page changed while resuming it; restart this search to avoid skipping conversations.");
  }
  const nativeNext = typeof raw.nextCursor === "string" ? raw.nextCursor : null;
  if (nativeNext !== null && nativeNext === cursor.nativeCursor) {
    throw new RuntimeError("PROCESS_FAILED", "Native conversation history did not advance its cursor.", 502);
  }
  const matches = threads.flatMap((thread, index) =>
    index >= cursor.offset && thread.kind === input.source
      && (input.hostId === undefined || thread.hostId === input.hostId)
      && thread.title.toLocaleLowerCase().includes(query) ? [{ thread, index }] : []);
  const limits = { maxBytes: input.maxBytes, maxEstimatedTokens: input.maxEstimatedTokens };
  return fitResponsePage({
    items: matches.slice(0, input.limit),
    // Reserve room for current-Task operator/coordination notices. Gateway
    // measures the complete final envelope before any delivery is committed.
    limits: { maxBytes: Math.floor(limits.maxBytes / 2), maxEstimatedTokens: Math.floor(limits.maxEstimatedTokens / 2) },
    buildPage: selected => {
      const remainingHere = selected.length < matches.length;
      const nextCursor = remainingHere ? encodeCursor({
        version: 1, selection, nativeCursor: cursor.nativeCursor,
        offset: selected.at(-1)!.index + 1, pageDigest,
      }) : nativeNext === null ? null : encodeCursor({
        version: 1, selection, nativeCursor: nativeNext, offset: 0, pageDigest: null,
      });
      return {
        schemaVersion: "scr.conversations/list/v2", source: input.source, archived: input.archived,
        threads: selected.map(item => item.thread),
        page: {
          limit: input.limit, returned: selected.length, scanned: threads.length - cursor.offset,
          exhausted: nextCursor === null, nextCursor,
          scope: "native-history-page",
        },
        responseBudget: { scope: "call-tool-result", ...limits, tokenEstimate: RESPONSE_TOKEN_ESTIMATE },
      };
    },
  });
}
