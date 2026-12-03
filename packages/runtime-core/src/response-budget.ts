import { RuntimeError } from "./errors.js";

export interface ResponseBudgetLimits {
  readonly maxBytes: number;
  readonly maxEstimatedTokens: number;
}

export const MIN_RESPONSE_BUDGET: ResponseBudgetLimits = {
  maxBytes: 8 * 1024,
  maxEstimatedTokens: 3 * 1024,
};

export const MAX_RESPONSE_BUDGET: ResponseBudgetLimits = {
  maxBytes: 128 * 1024,
  maxEstimatedTokens: 32 * 1024,
};

export const DEFAULT_RESPONSE_BUDGET: ResponseBudgetLimits = {
  maxBytes: 32 * 1024,
  maxEstimatedTokens: 8_000,
};

export const RESPONSE_TOKEN_ESTIMATE = "ceil(utf8Bytes / 3)" as const;

/** A deliberately named estimate, not model-tokenizer accounting. Includes JSON escaping. */
export function jsonResponseSize(value: unknown): { readonly utf8Bytes: number; readonly estimatedTokens: number } {
  const json = JSON.stringify(value, (_key, child: unknown) => typeof child === "bigint" ? child.toString() : child) ?? "null";
  const utf8Bytes = Buffer.byteLength(json, "utf8");
  return { utf8Bytes, estimatedTokens: Math.ceil(utf8Bytes / 3) };
}

/** Exact primary CallToolResult shape, including pretty text and its structured copy. */
export function mcpPrimaryResponse(value: unknown): {
  readonly content: readonly { readonly type: "text"; readonly text: string }[];
  readonly structuredContent: { readonly schemaVersion: "scr.mcp-tool-result/v2"; readonly result: unknown };
} {
  const text = JSON.stringify(value, (_key, child: unknown) => typeof child === "bigint" ? child.toString() : child, 2) ?? "null";
  return {
    content: [{ type: "text", text }],
    structuredContent: { schemaVersion: "scr.mcp-tool-result/v2", result: JSON.parse(text) as unknown },
  };
}

/** Cut only between records; the builder must advance its continuation by selected.length. */
export function fitResponsePage<Item, Page>(input: {
  readonly items: readonly Item[];
  readonly buildPage: (selected: readonly Item[]) => Page;
  readonly limits: ResponseBudgetLimits;
  readonly measure?: (page: Page) => unknown;
}): Page {
  const measure = input.measure ?? mcpPrimaryResponse;
  const inspect = (count: number) => {
    const page = input.buildPage(input.items.slice(0, count));
    const size = jsonResponseSize(measure(page));
    return { page, size, fits: size.utf8Bytes <= input.limits.maxBytes && size.estimatedTokens <= input.limits.maxEstimatedTokens };
  };
  const full = inspect(input.items.length);
  if (full.fits) return full.page;
  const first = input.items.length === 0 ? full : inspect(1);
  if (first.fits) {
    let best = first.page, low = 2, high = input.items.length - 1;
    while (low <= high) {
      const count = Math.floor((low + high) / 2), candidate = inspect(count);
      if (candidate.fits) { best = candidate.page; low = count + 1; } else high = count - 1;
    }
    return best;
  }
  const required = first.size;
  throw new RuntimeError(
    "POLICY_DENIED",
    "The response budget cannot hold one complete record and its continuation. Increase the budget or request less detail.",
    409,
    { requiredBytes: required.utf8Bytes, requiredEstimatedTokens: required.estimatedTokens, ...input.limits },
  );
}
