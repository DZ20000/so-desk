import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import type { DesktopTaskDetail, DesktopTaskWorkspaceSnapshot } from "../../../src/shared.js";
import { createConnectionApi } from "../connections/component-harness.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { detail, message, deferred } from "../tasks-domain/fixtures.js";
import { task, snapshot } from "../overview/fixtures.js";
export { detail, message, deferred, task };

export function page(ids: readonly string[], input: { offset?: number; nextOffset?: number | null; total?: number; revision?: number } = {}): DesktopTaskWorkspaceSnapshot {
  const tasks = ids.map(id => task(id)); const base = snapshot(tasks); const total = input.total ?? tasks.length;
  return { ...base, revision: input.revision ?? 1, offset: input.offset ?? 0, limit: 64, nextOffset: input.nextOffset ?? null,
    totalTaskCount: total, totalProjectCount: total === 0 ? 0 : 1,
    projects: total === 0 ? [] : base.projects.map(project => ({ ...project, taskCount: total, activeTaskCount: total })) };
}
export function setupTaskApi() {
  queryClient.clear();
  const fixture = createConnectionApi();
  const api = { ...fixture.api,
    getTaskWorkspace: vi.fn(async (_offset?: number, _limit?: number): Promise<DesktopTaskWorkspaceSnapshot> => page([])),
    getTaskDetail: vi.fn(async (id: string, _limit?: number, _before?: number): Promise<DesktopTaskDetail> => detail(id)),
    getTaskCoordinationInbox: vi.fn(), getApprovals: vi.fn(async () => []),
    sendTaskUserMessage: vi.fn(), invokeTool: vi.fn(), selectProjectWorkspace: vi.fn(), chooseProjectWorkspace: vi.fn(),
    claimTask: vi.fn(), acknowledgeTaskMessage: vi.fn(), consumeTaskCoordination: vi.fn(),
  };
  Object.defineProperty(window, "sovereign", { configurable: true, value: api });
  return { ...fixture, api };
}
export function QueryWrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
export function writeCalls(api: ReturnType<typeof setupTaskApi>["api"]): number {
  return [api.start, api.stop, api.startSecureTunnel, api.stopSecureTunnel, api.startGeminiConnection, api.stopGeminiConnection,
    api.chooseWorkspace, api.chooseProjectWorkspace, api.selectProjectWorkspace, api.sendTaskUserMessage, api.invokeTool,
    api.claimTask, api.acknowledgeTaskMessage, api.consumeTaskCoordination].reduce((total, fn) => total + fn.mock.calls.length, 0);
}
