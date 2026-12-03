import { join } from "node:path";
import type { ControlPlaneControllerOptions } from "@sovereign/control-plane";
import { createNativeConversationContinuationProvider } from "@sovereign/gateway/continuation";

/** The launcher-consumed product owner grant is required before enabling native IO. */
export function taskContinuationOwnerOptions(environment: NodeJS.ProcessEnv, userDataPath: string, registeredOwner: boolean):
  Pick<ControlPlaneControllerOptions, "taskContinuationProviderFactory" | "taskContinuationAiwebConfigured"> {
  if (!registeredOwner) return {};
  const model = environment.SOVEREIGN_CONTINUATION_AIWEB_MODEL;
  const configured = typeof model === "string" && /^[0-9a-z][0-9a-z ._-]{1,40}$/iu.test(model);
  return {
    taskContinuationAiwebConfigured: configured,
    taskContinuationProviderFactory: workspaceRoot => createNativeConversationContinuationProvider({
      environment,
      ...(configured ? { aiweb: { workspaceRoot, stateRoot: join(userDataPath, "task-continuation", "aiweb"), model: model!, environment } } : {}),
    }),
  };
}
