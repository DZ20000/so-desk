import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopTaskArchiveFilter, DesktopTaskSummary } from "../../packages/control-plane-contract/src/index.js";
import { TaskRegistry } from "../../packages/control-plane/src/task-registry.js";
import { fixture } from "./task-registry-fixture.js";

type Fixture = Awaited<ReturnType<typeof fixture>>;
const principal = "history-principal";
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime("2026-11-26T00:00:00.000Z"); });
function create(f: Fixture, title: string, projectRoot = f.workspace) {
  return f.registry.createTask({ title, status: "succeeded", projectRoot }, principal, f.workspace);
}
function refs(f: Fixture, tasks: readonly DesktopTaskSummary[]) {
  return tasks.map(task => ({ taskId: task.id, expectedUpdatedAt: f.registry.requiredTask(task.id).updatedAt }));
}
function archive(f: Fixture, tasks: readonly DesktopTaskSummary[]) {
  return f.registry.organizeTasks({ mode: "apply", operation: "archive", projectId: tasks[0]!.projectId, tasks: refs(f, tasks) });
}

describe("organization quotas and retained history", () => {
  it("keeps every archived task reachable past both 200 per project and offset 500", async () => {
    const f = await fixture(), saved: DesktopTaskSummary[] = [];
    for (let batch = 0; batch < 4; batch++) {
      const tasks = Array.from({ length: batch === 3 ? 20 : 200 }, (_, index) => create(f, "History " + batch + "-" + index));
      saved.push(...tasks);
      archive(f, tasks);
      vi.setSystemTime(Date.now() + 1_000);
    }
    const active = create(f, "Current goal");
    expect(f.registry.snapshot().totalTaskCount).toBe(1);
    for (const filter of ["archived", "all"] as const) {
      const ids: string[] = [];
      let offset: number | null = 0;
      do {
        const page = f.registry.snapshotForPrincipal(principal, offset, 100, filter);
        expect(page.totalTaskCount).toBe(filter === "all" ? 621 : 620);
        expect(page.projects[0]?.taskCount).toBe(filter === "all" ? 621 : 620);
        expect(page.limit).toBeLessThanOrEqual(100);
        expect(Buffer.byteLength(JSON.stringify(page, null, 2), "utf8")).toBeLessThanOrEqual(640 * 1024);
        ids.push(...page.projects.flatMap(project => project.tasks.map(task => task.id)));
        offset = page.nextOffset;
      } while (offset !== null);
      expect(new Set(ids).size).toBe(ids.length);
      expect(new Set(ids)).toEqual(new Set(filter === "all" ? [...saved, active].map(task => task.id) : saved.map(task => task.id)));
    }
    const tail = f.registry.snapshot(600, 100, "archived");
    expect(tail.limit).toBe(20); expect(tail.nextOffset).toBeNull();
    expect(f.registry.detail(saved[0]!.id).messages[0]?.role).toBe("system");
    expect(f.registry.snapshotForPrincipal("someone-else", 0, 100, "all").projects).toEqual([]);
    for (const offset of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) expect(() => f.registry.snapshot(offset)).toThrow();
    expect(() => f.registry.snapshot(0, 100, "invalid" as DesktopTaskArchiveFilter)).toThrow();
  }, 60_000);

  it("does not reorder archived pages when another project receives current activity", async () => {
    const f = await fixture(), roots = [join(f.workspace, "a"), join(f.workspace, "b")];
    for (const root of roots) await mkdir(root);
    const a = Array.from({ length: 4 }, (_, i) => create(f, "A " + i, roots[0]!));
    const b = Array.from({ length: 4 }, (_, i) => create(f, "B " + i, roots[1]!));
    archive(f, a);
    vi.setSystemTime(Date.now() + 10); archive(f, b);
    const first = f.registry.snapshot(0, 4, "archived");
    expect(new Set(first.projects.flatMap(project => project.tasks.map(task => task.id)))).toEqual(new Set(b.map(task => task.id)));
    vi.setSystemTime(Date.now() + 10); create(f, "New activity in A", roots[0]!);
    const second = f.registry.snapshot(first.nextOffset!, 4, "archived");
    expect(new Set(second.projects.flatMap(project => project.tasks.map(task => task.id)))).toEqual(new Set(a.map(task => task.id)));
  });

  it("releases project capacity only by archive and refuses an over-capacity restore atomically", async () => {
    const f = await fixture();
    const tasks = Array.from({ length: 200 }, (_, i) => create(f, "Task " + i));
    expect(() => create(f, "Overflow")).toThrowError(expect.objectContaining({ code: "POLICY_DENIED" }));
    archive(f, tasks.slice(0, 2)); create(f, "Replacement");
    const input = { operation: "restore" as const, projectId: tasks[0]!.projectId };
    const preview = f.registry.organizeTasks({ ...input, mode: "preview", taskIds: tasks.slice(0, 2).map(task => task.id) });
    expect(preview.eligibleTaskIds).toEqual([]);
    expect(preview.items.every(item => item.reasons.includes("capacity-full"))).toBe(true);
    expect(() => f.registry.organizeTasks({ ...input, mode: "apply", tasks: preview.items.map(item => item.ref) }))
      .toThrowError(expect.objectContaining({ code: "POLICY_DENIED" }));
    expect(f.registry.snapshot().totalTaskCount).toBe(199);
    expect(f.registry.snapshot(0, 100, "archived").totalTaskCount).toBe(2);
    f.registry.organizeTasks({ ...input, mode: "apply", tasks: [preview.items[0]!.ref] });
    expect(f.registry.snapshot().totalTaskCount).toBe(200);
  }, 60_000);

  it("keeps the global 500 unarchived bound after history is retained", async () => {
    const f = await fixture(), saved = create(f, "Saved history");
    archive(f, [saved]);
    for (let project = 0; project < 3; project++) {
      const root = join(f.workspace, "live-" + project); await mkdir(root);
      for (let i = 0; i < (project === 2 ? 100 : 200); i++) create(f, "Live " + project + "-" + i, root);
    }
    expect(f.registry.snapshot().totalTaskCount).toBe(500);
    expect(f.registry.snapshot(0, 100, "all").totalTaskCount).toBe(501);
    expect(() => create(f, "Overflow")).toThrowError(expect.objectContaining({ code: "POLICY_DENIED" }));
    expect(() => f.registry.organizeTasks({ mode: "apply", operation: "restore", projectId: saved.projectId, tasks: refs(f, [saved]) }))
      .toThrowError(expect.objectContaining({ code: "POLICY_DENIED" }));
    expect(f.registry.requiredTask(saved.id).archivedAt).not.toBeNull();
  }, 60_000);
});
