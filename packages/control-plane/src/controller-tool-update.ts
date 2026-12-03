import type { GatewayRuntimeHandle, GatewayRuntimeToolUpdate } from "@sovereign/gateway/runtime";
import type { TaskRegistry } from "./task-registry.js";

/** Internal signed-code ABI. Registry, adapter and workspace authority stay owned here. */
export type ControllerToolDefinitionsUpdate = (context: Parameters<GatewayRuntimeToolUpdate>[0] & {
  readonly taskRegistry: TaskRegistry;
}) => ReturnType<GatewayRuntimeToolUpdate>;

export async function applyControllerToolDefinitionsUpdate(
  runtime: GatewayRuntimeHandle, taskRegistry: TaskRegistry, prepare: ControllerToolDefinitionsUpdate,
): Promise<void> {
  await runtime.updateAllToolDefinitions(context => prepare({ ...context, taskRegistry }));
}
