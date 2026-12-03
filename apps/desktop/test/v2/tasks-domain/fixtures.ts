import type { DesktopTaskDetail, DesktopTaskExecution, DesktopTaskMessage, DesktopTaskStatus } from "../../../src/shared.js";

export function runningExecution(taskId: string, agentId: string, observedAt = Date.now()): DesktopTaskExecution {
  const now = new Date(observedAt).toISOString();
  return { id: "execution-" + taskId, agentId, source: "observed-tools", nativeTurnId: null,
    state: "running", reason: null, startedAt: now, elapsedMs: 0, runningSince: now,
    runningUntil: new Date(observedAt + 300000).toISOString(), lastObservedAt: now, endedAt: null };
}

export function message(taskId: string, sequence: number, content: string, patch: Partial<DesktopTaskMessage> = {}): DesktopTaskMessage {
  return { id: taskId + "-message-" + sequence, taskId, sequence, role: "user", agentId: null, agentName: null,
    content, createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, sequence)).toISOString(), acknowledgedAt: null, ...patch };
}
export function detail(taskId: string, messages: readonly DesktopTaskMessage[] = [], status: DesktopTaskStatus = "running"): DesktopTaskDetail {
  return { task: {
    id: taskId, projectId: "test-project", projectName: "Test", projectRoot: "C:/Projects/test", title: "Test task",
    category: "development", status, source: "agent", summary: "", currentStep: "", progress: { current: null, total: null, label: null }, steps: [],
    agent: { id: "test-agent", name: "Test agent", principalId: null, presence: "online", lastHeartbeatAt: "2026-01-01T00:00:00.000Z" },
    lastActivityLabel: null, lastActivityAt: null, unreadUserMessageCount: messages.filter(x => x.role === "user" && x.acknowledgedAt === null).length,
    coordinationPendingCount: 0, messageCount: messages.length, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    completedAt: status === "succeeded" || status === "cancelled" ? "2026-01-01T00:00:00.000Z" : null,
  }, messages, messagesTruncated: false, oldestMessageSequence: messages[0]?.sequence ?? null, newestMessageSequence: messages.at(-1)?.sequence ?? null };
}
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
