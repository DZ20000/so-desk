import type { ControlPlaneControllerOptions } from "./controller-options.js";
import type { TaskRegistry } from "./task-registry.js";
import { TaskContinuationService } from "./task-continuation-service.js";

export function controllerTaskContinuation(options: ControlPlaneControllerOptions, registry: TaskRegistry,
  isAuthoritative: () => boolean, mayDispatch: () => Promise<boolean>): TaskContinuationService {
  return new TaskContinuationService({
    store: registry.continuationStore(), task: id => registry.requiredTask(id), isAuthoritative, mayDispatch,
    ...(options.taskContinuationProvider === undefined ? {} : { provider: options.taskContinuationProvider }),
    ...(options.taskContinuationProviderFactory === undefined ? {} : { providerForWorkspace: options.taskContinuationProviderFactory }),
    aiwebFallbackConfigured: options.taskContinuationAiwebConfigured === true,
  });
}
