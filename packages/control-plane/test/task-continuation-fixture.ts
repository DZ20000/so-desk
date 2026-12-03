import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, vi } from "vitest";
import type { ConversationContinuationAttempt, ConversationContinuationResult, NativeConversationContinuationProvider } from "@sovereign/gateway/continuation";
import type { TaskContinuationTarget } from "@sovereign/control-plane-contract";
import { TaskRegistry } from "../src/task-registry.js";
import { TaskContinuationService } from "../src/task-continuation-service.js";

export const PRINCIPAL = "continuation-owner";
export const TARGET: TaskContinuationTarget = { kind: "codex", threadId: "fixture-thread", hostId: "fixture-host" };
const services: TaskContinuationService[] = [], registries: TaskRegistry[] = [], databases: DatabaseSync[] = [], roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const service of services.splice(0)) await service.close();
  for (const database of [...databases.splice(0), ...registries.splice(0)]) { try { database.close(); } catch { /* Explicit restart. */ } }
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 })));
});
export function accepted(attempt: ConversationContinuationAttempt): ConversationContinuationResult {
  return { status: "accepted", transport: "native", receipt: { attemptId: attempt.attemptId, target: { ...attempt.target },
    acceptedAt: new Date().toISOString(), evidence: "native-verified-target-tool-success" } };
}
export function provider() {
  return {
    inspectTarget: vi.fn<NativeConversationContinuationProvider["inspectTarget"]>(async target => ({ target, native: "ready", activity: "idle", verified: true })),
    sendOnce: vi.fn<NativeConversationContinuationProvider["sendOnce"]>(async attempt => accepted(attempt)),
    listTargets: vi.fn<NativeConversationContinuationProvider["listTargets"]>(async () => ({ native: "ready", targets: [{ target: TARGET, title: "Fixture conversation", activity: "idle" }], nextCursor: null })),
  };
}
export function openRegistry(path: string): TaskRegistry { const value = new TaskRegistry({ databasePath: path }); registries.push(value); return value; }
export function service(registry: TaskRegistry, native: NativeConversationContinuationProvider = provider(), options: { authoritative?: () => boolean; mayDispatch?: () => Promise<boolean>; aiwebFallbackConfigured?: boolean } = {}) {
  const value = new TaskContinuationService({ store: registry.continuationStore(), task: id => registry.requiredTask(id), provider: native,
    isAuthoritative: options.authoritative ?? (() => true), aiwebFallbackConfigured: options.aiwebFallbackConfigured === true, ...(options.mayDispatch === undefined ? {} : { mayDispatch: options.mayDispatch }) });
  services.push(value); value.activate(); return value;
}
export async function fixture(options: { authoritative?: () => boolean; mayDispatch?: () => Promise<boolean>; aiwebFallbackConfigured?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "scr-task-continuation-")); roots.push(root);
  const workspace = join(root, "workspace"); await mkdir(workspace);
  const databasePath = join(root, "tasks.sqlite"), registry = openRegistry(databasePath), native = provider();
  const task = registry.createTask({ projectRoot: workspace, title: "Bound task", status: "running", agentId: "owner", agentName: "Owner" },
    PRINCIPAL, workspace, "agent", "transport-owner");
  const worker = service(registry, native, options), database = new DatabaseSync(databasePath); databases.push(database);
  return { root, workspace, databasePath, registry, native, task, worker, database,
    bind: (target = TARGET) => worker.bind({ taskId: task.id, expectedGeneration: worker.status(task.id).generation, target }),
    save: (content = "Continue this original task.") => registry.addUserMessage(task.id, content).messages.filter(message => message.role === "user").at(-1)!,
    status: () => worker.status(task.id),
  };
}
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
