import { DatabaseSync } from "node:sqlite";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, vi } from "vitest";

import type { DesktopTaskSource, DesktopTaskSummary, SendTaskCoordinationMessageInput } from "../../packages/control-plane-contract/src/index.js";
import { TaskRegistry } from "../../packages/control-plane/src/task-registry.js";

export const NOW = "2026-11-25T01:00:00.000Z";
export const PRINCIPAL = "principal-shared";
const roots: string[] = [];
const registries: TaskRegistry[] = [];
const databases: DatabaseSync[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});

afterEach(async () => {
  vi.useRealTimers();
  for (const connection of [...databases.splice(0), ...registries.splice(0)]) {
    try { connection.close(); } catch { /* Closed explicitly by migration tests. */ }
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 })));
});

export function openRegistry(databasePath: string): TaskRegistry {
  const registry = new TaskRegistry({ databasePath });
  registries.push(registry);
  return registry;
}

export async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "scr-coordination-piggyback-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const databasePath = join(root, "tasks.sqlite");
  return { root, workspace, databasePath, registry: openRegistry(databasePath) };
}

export type Fixture = Awaited<ReturnType<typeof fixture>>;

export function database(value: Fixture): DatabaseSync {
  const connection = new DatabaseSync(value.databasePath);
  databases.push(connection);
  return connection;
}

export function task(value: Fixture, agentId: string, sessionId = `transport-${agentId}`,
  principalId = PRINCIPAL, projectRoot = value.workspace, source: DesktopTaskSource = "agent"): DesktopTaskSummary {
  return value.registry.createTask({ projectRoot, title: `${agentId} task`, status: "running", agentId, agentName: `${agentId} name` },
    principalId, value.workspace, source, sessionId);
}

export function context(value: Fixture, sessionId: string | null, principalId = PRINCIPAL) {
  return { principalId, workspaceRoot: value.workspace, sessionId, now: new Date().toISOString() };
}

export function input(sender: DesktopTaskSummary, recipient: DesktopTaskSummary,
  overrides: Partial<SendTaskCoordinationMessageInput> = {}): SendTaskCoordinationMessageInput {
  return { sourceTaskId: sender.id, sourceSessionId: `mailbox-${sender.agent.id}`, sourceAgentId: sender.agent.id!,
    targetTaskId: recipient.id, content: "Coordination is advisory, not operator authority.", idempotencyKey: "message-1", ...overrides };
}
