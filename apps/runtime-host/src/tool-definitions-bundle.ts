import { createBuiltinTools, createDeveloperEssentialsToolPack, createCapabilityDirectoryTools } from "@sovereign/gateway/runtime";
import { createTaskGatewayToolDefinitions, type ControllerToolDefinitionsUpdate } from "@sovereign/control-plane";

/** Signed bundle ABI: only handlers that can reuse the current resource owners. */
export const toolDefinitionsUpdate: {
  readonly protocolVersion: 1;
  readonly prepare: ControllerToolDefinitionsUpdate;
} = {
  protocolVersion: 1,
  prepare: (context) => [
    ...createBuiltinTools(context.adapter),
    ...createDeveloperEssentialsToolPack(context.adapter).definitions,
    ...createCapabilityDirectoryTools(context.capabilityDirectory),
    ...createTaskGatewayToolDefinitions(context.taskRegistry, context.workspaceRoot, context.workspaceId),
  ].filter((definition) => context.definitions.some((existing) => existing.spec.name === definition.spec.name)),
};
