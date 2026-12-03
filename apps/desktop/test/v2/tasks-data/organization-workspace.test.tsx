// @vitest-environment jsdom
import "./environment.js";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { DesktopTaskWorkspaceSnapshot } from "../../../src/shared.js";
import { useOrganizationWorkspace } from "../../../src/renderer/features/tasks/organization-queries.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { QueryWrapper, deferred, setupTaskApi, task, writeCalls } from "./harness.js";

const at = "2026-01-02T12:00:00.000Z";
function page(offset: number, total: number, revision = 1, prefix = "archived"): DesktopTaskWorkspaceSnapshot {
  const ids = Array.from({ length: Math.min(50, total - offset) }, (_, index) => prefix + "-" + (offset + index));
  return { schemaVersion: "scr.task-workspace/v1", generatedAt: at, revision, offset, limit: ids.length,
    nextOffset: offset + ids.length < total ? offset + ids.length : null, totalTaskCount: total, totalProjectCount: total === 0 ? 0 : 1,
    projects: total === 0 ? [] : [{ id: "project-example", name: "Example", root: "C:/Projects/example", status: "active",
      taskCount: total, activeTaskCount: 0, attentionTaskCount: 0, onlineAgentCount: 0, updatedAt: at,
      tasks: ids.map(id => task(id, { status: "succeeded", archivedAt: at, updatedAt: at })) }] };
}
function setup() {
  const fixture = setupTaskApi();
  const api = { ...fixture.api, organizeTasks: vi.fn(),
    getTaskWorkspace: vi.fn(async (_offset?: number, _limit?: number, _filter?: "unarchived" | "archived" | "all") => page(0, 0)) };
  Object.defineProperty(window, "sovereign", { configurable: true, value: api });
  return { ...fixture, api };
}
afterEach(() => { cleanup(); queryClient.clear(); });

it("accepts an empty archived history without requesting another page or reporting an error", async () => {
  const f = setup();
  const hook = renderHook(() => useOrganizationWorkspace("archived", true), { wrapper: QueryWrapper });
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  expect(hook.result.current.error).toBeNull();
  expect(hook.result.current.entries).toEqual([]);
  expect(hook.result.current.total).toBe(0);
  expect(hook.result.current.hasMore).toBe(false);
  await act(async () => { await hook.result.current.loadMore(); });
  expect(f.api.getTaskWorkspace).toHaveBeenCalledExactlyOnceWith(0, 50, "archived");
  expect(f.api.organizeTasks).not.toHaveBeenCalled();
});

it("loads archived records past offset 500 only through explicit pages with the exact archive filter", async () => {
  const f = setup();
  f.api.getTaskWorkspace.mockImplementation(async offset => page(offset ?? 0, 651));
  const hook = renderHook(() => useOrganizationWorkspace("archived", true), { wrapper: QueryWrapper });
  await waitFor(() => expect(hook.result.current.entries).toHaveLength(50));
  expect(f.api.getTaskWorkspace).toHaveBeenCalledExactlyOnceWith(0, 50, "archived");
  for (let index = 1; index <= 13; index += 1) {
    await act(async () => { await hook.result.current.loadMore(); });
    await waitFor(() => expect(hook.result.current.entries).toHaveLength(Math.min((index + 1) * 50, 651)));
  }
  expect(hook.result.current.entries.at(-1)?.task.id).toBe("archived-650");
  expect(hook.result.current.hasMore).toBe(false);
  expect(f.api.getTaskWorkspace.mock.calls).toEqual(Array.from({ length: 14 }, (_, index) => [index * 50, 50, "archived"]));
  expect(f.api.organizeTasks).not.toHaveBeenCalled();
  expect(writeCalls(f.api)).toBe(0);
});

it("keeps manually loaded history across unrelated revisions, deduplicates IDs, and refreshes from zero", async () => {
  const f = setup(); let latest = false;
  f.api.getTaskWorkspace.mockImplementation(async offset => {
    if (latest) return page(offset ?? 0, 100, 3, "new");
    if (offset === 0) return page(0, 100, 1, "old");
    const next = page(50, 100, 2, "old");
    return { ...next, projects: next.projects.map(project => ({ ...project, tasks: [
      task("old-49", { status: "succeeded", archivedAt: at, updatedAt: at, title: "Refreshed duplicate" }), ...project.tasks.slice(1),
    ] })) };
  });
  const hook = renderHook(() => useOrganizationWorkspace("all", true), { wrapper: QueryWrapper });
  await waitFor(() => expect(hook.result.current.entries).toHaveLength(50));
  await act(async () => { await hook.result.current.loadMore(); });
  await waitFor(() => expect(hook.result.current.entries).toHaveLength(99));
  expect(hook.result.current.error).toBeNull();
  expect(hook.result.current.entries.filter(entry => entry.task.id === "old-49")).toHaveLength(1);
  expect(hook.result.current.entries.find(entry => entry.task.id === "old-49")?.task.title).toBe("Refreshed duplicate");
  latest = true;
  await act(async () => { await hook.result.current.refresh(); });
  await waitFor(() => expect(hook.result.current.entries[0]?.task.id).toBe("new-0"));
  expect(f.api.getTaskWorkspace.mock.calls).toEqual([[0, 50, "all"], [50, 50, "all"], [0, 50, "all"]]);
  expect(f.api.organizeTasks).not.toHaveBeenCalled();
});

it("rejects a repeated cursor instead of issuing an unbounded history read", async () => {
  const f = setup();
  f.api.getTaskWorkspace.mockResolvedValue({ ...page(0, 100), nextOffset: 0 });
  const hook = renderHook(() => useOrganizationWorkspace("archived", true), { wrapper: QueryWrapper });
  await waitFor(() => expect(hook.result.current.error).not.toBeNull());
  expect(hook.result.current.entries).toEqual([]);
  await act(async () => { await hook.result.current.loadMore(); });
  expect(f.api.getTaskWorkspace).toHaveBeenCalledOnce();
  expect(f.api.organizeTasks).not.toHaveBeenCalled();
});

it("keeps archive history inactive until opened and discards the old runtime's late reply", async () => {
  const f = setup(); const old = deferred<DesktopTaskWorkspaceSnapshot>();
  f.api.getTaskWorkspace.mockImplementationOnce(() => old.promise).mockResolvedValue(page(0, 1, 2, "new"));
  const hook = renderHook(({ active }) => useOrganizationWorkspace("archived", active), { initialProps: { active: false }, wrapper: QueryWrapper });
  expect(f.api.getTaskWorkspace).not.toHaveBeenCalled();
  hook.rerender({ active: true });
  await waitFor(() => expect(f.api.getTaskWorkspace).toHaveBeenCalledOnce());
  f.changeState({ credentialGeneration: f.state().credentialGeneration + 1 });
  await act(async () => { old.resolve(page(0, 1, 1, "old")); });
  await waitFor(() => expect(hook.result.current.entries[0]?.task.id).toBe("new-0"));
  expect(f.api.organizeTasks).not.toHaveBeenCalled();
});
