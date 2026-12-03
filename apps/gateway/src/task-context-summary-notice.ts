import type { ToolCatalog } from "@sovereign/toolkit";
import type { Principal } from "@sovereign/runtime-core";

/** Piggybacks only on the originating authenticated tool call; never sends a turn. */
export async function taskContextSummaryNotice(catalog: ToolCatalog, principal: Principal, sessionId: string | null, toolName: string): Promise<readonly {type:"text";text:string}[]> {
  if (!sessionId || toolName.startsWith("tasks.context.summary.") || !catalog.definitions.some(tool => tool.spec.name === "tasks.context.summary.pending")) return [];
  try {
    const value = await catalog.invoke("tasks.context.summary.pending", {principal, sessionId}, {}) as {requests?: readonly unknown[]};
    if (!value.requests?.length) return [];
    return [{type:"text",text:["SOVEREIGN_TASK_CONTEXT_SUMMARY_REQUEST",
      "System maintenance request for this existing Task/session, not an operator message or new turn. At a natural break in the current work, use tasks.context.summary.submit with this request id, taskId and your existing agentId. Summarize the observed stage in concise sections: work completed, factual results/decisions, unfinished work. Use your actual current work context; do not invent activity or disclose private reasoning. Time measures observed tool activity plus short gaps, not all model thinking. Preserve normal work and tool results. A null message range means there are no Task messages to fold. Never send a new ChatGPT message to obtain a summary.",
      "If tasks.context.summary.submit is absent from your cached tool list, use the existing tasks.message.send with the same taskId and agentId, no blocks, and exact content: SOVEREIGN_TASK_CONTEXT_SUMMARY <requestId> followed by a newline and the summary. SO validates this same pending request/session/owner and stores only the stage summary; it does not add an ordinary message. Do not use a fabricated request id.",
      JSON.stringify(value)].join("\n\n")}];
  } catch { return []; }
}
