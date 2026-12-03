import type { CallToolResult, ImageContent } from "@modelcontextprotocol/sdk/types.js";
import { DEFAULT_RESPONSE_BUDGET, MIN_RESPONSE_BUDGET, MAX_RESPONSE_BUDGET, RESPONSE_TOKEN_ESTIMATE, jsonResponseSize, type ResponseBudgetLimits } from "@sovereign/runtime-core";
import { serializeResult, structuredToolResult } from "./mcp-tool-result.js";

export interface McpInboxNotice {
  readonly value: unknown;
  readonly notice: string;
}

export interface ListResponseBudget extends ResponseBudgetLimits {
  readonly facade: boolean;
}

/** Only these read projections opt into a whole-response budget. Mutation
 * results and native UI snapshots are never reduced or reinterpreted here. */
export function listResponseBudget(
  toolName: string, result: unknown, isError: boolean, requestInput?: Readonly<Record<string, unknown>>,
): ListResponseBudget | undefined {
  if (isError) {
    const target = toolName === "capabilities.execute" ? requestInput?.toolName : toolName;
    if (target !== "tasks.list" && target !== "conversations.list") return undefined;
    const input = toolName === "capabilities.execute" ? requestInput?.input : requestInput;
    const request = input !== null && typeof input === "object" ? input as Record<string, unknown> : {};
    // Invalid arguments still receive the tool's explicit validation error.
    // They cannot turn the error's attached inbox into an unbounded response.
    const number = (value: unknown, minimum: number, maximum: number, fallback: number) =>
      Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum ? Number(value) : fallback;
    return {
      maxBytes: number(request.maxBytes, MIN_RESPONSE_BUDGET.maxBytes, MAX_RESPONSE_BUDGET.maxBytes, DEFAULT_RESPONSE_BUDGET.maxBytes),
      maxEstimatedTokens: number(request.maxEstimatedTokens, MIN_RESPONSE_BUDGET.maxEstimatedTokens, MAX_RESPONSE_BUDGET.maxEstimatedTokens, DEFAULT_RESPONSE_BUDGET.maxEstimatedTokens),
      facade: false,
    };
  }
  if (result === null || typeof result !== "object") return undefined;
  let primary = result;
  let targetName = toolName;
  const facade = toolName === "capabilities.execute";
  if (facade) {
    if (!("schemaVersion" in result) || result.schemaVersion !== "scr.capabilities/execution/v1"
        || !("targetToolName" in result) || typeof result.targetToolName !== "string"
        || !("result" in result) || result.result === null || typeof result.result !== "object") return undefined;
    targetName = result.targetToolName;
    primary = result.result;
  }
  if (!["tasks.list", "conversations.list"].includes(targetName) || !("responseBudget" in primary)) return undefined;
  const budget = primary.responseBudget;
  if (budget === null || typeof budget !== "object" || !("scope" in budget) || budget.scope !== "call-tool-result"
      || !("maxBytes" in budget) || !Number.isSafeInteger(budget.maxBytes) || Number(budget.maxBytes) <= 0
      || !("maxEstimatedTokens" in budget) || !Number.isSafeInteger(budget.maxEstimatedTokens)
      || Number(budget.maxEstimatedTokens) <= 0) return undefined;
  return { maxBytes: Number(budget.maxBytes), maxEstimatedTokens: Number(budget.maxEstimatedTokens), facade };
}

export function withinResponseBudget(reply: unknown, limits: ResponseBudgetLimits, reserveBytes = 0): boolean {
  const size = jsonResponseSize(reply);
  return size.utf8Bytes + reserveBytes <= limits.maxBytes
    && size.estimatedTokens + Math.ceil(reserveBytes / 3) <= limits.maxEstimatedTokens;
}

export function renderMcpToolResult(
  result: unknown,
  operator: McpInboxNotice | undefined,
  coordination: McpInboxNotice | undefined,
  images: readonly ImageContent[],
  isError: boolean,
  limits?: ListResponseBudget,
): CallToolResult {
  const build = (primary: unknown): CallToolResult => ({
    ...(isError ? { isError: true } : {}),
    content: [{
      type: "text",
      text: [serializeResult(primary), ...(operator ? [operator.notice] : []),
        ...(coordination ? [coordination.notice] : [])].join("\n\n"),
    }, ...images],
    structuredContent: {
      ...structuredToolResult(primary),
      ...(operator ? { operatorInbox: operator.value } : {}),
      ...(coordination ? { coordinationInbox: coordination.value } : {}),
    },
  });
  if (limits === undefined) return build(result);
  const original = result as Record<string, unknown>;
  const primary = (limits.facade ? original.result : original) as Record<string, unknown>;
  let size = { utf8Bytes: 0, estimatedTokens: 0 };
  // The byte counters count themselves. Starting at zero only increases their
  // decimal widths, so this reaches the exact serialized size without slicing.
  for (;;) {
    const measuredPrimary = { ...primary, responseBudget: {
      ...primary.responseBudget as object, scope: "call-tool-result", maxBytes: limits.maxBytes,
      maxEstimatedTokens: limits.maxEstimatedTokens, tokenEstimate: RESPONSE_TOKEN_ESTIMATE, ...size,
    } };
    const reply = build(limits.facade ? { ...original, result: measuredPrimary } : measuredPrimary);
    const measured = jsonResponseSize(reply);
    if (measured.utf8Bytes === size.utf8Bytes && measured.estimatedTokens === size.estimatedTokens) return reply;
    size = measured;
  }
}
