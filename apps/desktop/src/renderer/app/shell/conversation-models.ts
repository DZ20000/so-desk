export interface ConversationModel {
  readonly source: "chatgpt" | "api";
  readonly id: string;
  readonly family: string;
  readonly effort?: string | undefined;
}
export interface CreationRoute {
  readonly modelSelection?: {
    readonly complete?: boolean;
    readonly defaultModel?: string | null;
    readonly variants: readonly (Omit<ConversationModel, "source"> & { readonly availability?: string })[];
  };
}
export interface ConversationReceipt {
  readonly jobId: string;
  readonly status: string;
  readonly conversationUrl?: string | null;
  readonly message?: string;
}
/** Keep provider exact identifiers; the registry does not establish live account availability. */
export function onlineModels(route: CreationRoute): readonly ConversationModel[] {
  return (route.modelSelection?.variants ?? []).filter(model =>
    (model.effort === "high" || model.effort === "xhigh" || model.effort === "pro") &&
    model.availability !== "disabled" && model.availability !== "unavailable" && model.availability !== "retired").map(model => ({ ...model, source: "chatgpt" }));
}
export const conversationModelKey = (model: ConversationModel): string => JSON.stringify([model.source, model.id]);
export function completedConversation(receipt: ConversationReceipt): string | null {
  if (receipt.status !== "complete" || !receipt.conversationUrl) return null;
  try {
    const url = new URL(receipt.conversationUrl);
    return url.origin === "https://chatgpt.com" && /^\/c\/[a-zA-Z0-9-]+$/.test(url.pathname) ? url.href : null;
  } catch { return null; }
}
