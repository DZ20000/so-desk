import { expect, it } from "vitest";
import type { TaskListPage } from "../../packages/control-plane-contract/src/index.js";
import { fixture } from "./task-registry-fixture.js";
const principal = "related-search-owner";
const items = (page: TaskListPage) => page.projects.flatMap(project => project.tasks);

it("finds a retained Chinese power-lock record without claiming its unmatched qualifier exists", async () => {
  const f = await fixture();
  const task = f.registry.createTask({ title: "显卡功耗、帧率与工具箱", summary: "GPU Current/Requested 30W；功耗锁定待恢复", status: "blocked" }, principal, f.workspace);
  f.registry.createTask({ title: "GPU screenshot", summary: "ordinary capture" }, principal, f.workspace);
  f.registry.createTask({ title: "GPU 功耗异常", summary: "another principal's private history" }, "other", f.workspace);
  expect(items(f.registry.queryForPrincipal(principal, { query: "GPU 功耗异常" }))).toEqual([]);
  for (const query of ["GPU 功耗异常", "GPU 功耗 异常"]) {
    const found = items(f.registry.queryForPrincipal(principal, { query, searchMode: "related" }));
    expect(found.map(item => item.id)).toEqual([task.id]);
    expect(found[0]?.searchMatch).toEqual({ kind: "related", matchedTerms: ["GPU", "功耗"], unmatchedTerms: ["异常"] });
    expect(found[0]?.matchEvidence?.every(hit => hit.excerpt.toLowerCase().includes(hit.term.toLowerCase()))).toBe(true);
    expect(found[0]?.matchEvidence?.some(hit => hit.term === "异常")).toBe(false);
  }
});

it("searches the same merged source as history reads and retracts it after restore", async () => {
  const f = await fixture();
  const source = f.registry.createTask({ title: "Original diagnostics", status: "succeeded" }, principal, f.workspace);
  const target = f.registry.createTask({ title: "Main work", status: "succeeded" }, principal, f.workspace);
  f.registry.addAgentMessage(source.id, "GPU Current/Requested 30W，功耗锁定待恢复。", "assistant", source.agent.id!, undefined, principal);
  const preview = f.registry.organizeTasks({ mode: "preview", operation: "merge", projectId: source.projectId, taskIds: [source.id], targetTaskId: target.id });
  f.registry.organizeTasks({ mode: "apply", operation: "merge", projectId: source.projectId, tasks: [preview.items[0]!.ref], target: preview.items[1]!.ref });
  const query = { query: "GPU 功耗异常", searchMode: "related" as const };
  const found = items(f.registry.queryForPrincipal(principal, query));
  expect(found.map(item => item.id)).toEqual([target.id]);
  expect(found[0]?.matchEvidence).toHaveLength(2);
  expect(found[0]?.matchEvidence?.every(hit => hit.sourceTaskId === source.id && hit.messageSequence === 2)).toBe(true);
  const current = f.registry.requiredTask(source.id);
  f.registry.organizeTasks({ mode: "apply", operation: "restore", projectId: source.projectId, tasks: [{ taskId: source.id, expectedUpdatedAt: current.updatedAt }] });
  expect(items(f.registry.queryForPrincipal(principal, query)).map(item => item.id)).toEqual([source.id]);
});

it("binds related search mode into pagination and preserves literal match evidence", async () => {
  const f = await fixture();
  for (const title of ["GPU 功耗异常", "GPU 功耗锁定"]) f.registry.createTask({ title, status: "succeeded" }, principal, f.workspace);
  const first = f.registry.queryForPrincipal(principal, { query: "GPU 功耗异常", searchMode: "related", cursor: "start", limit: 1 });
  expect(first.totalTaskCount).toBe(2);
  expect(first.nextCursor).not.toBeNull();
  expect(() => f.registry.queryForPrincipal(principal, { cursor: first.nextCursor!, searchMode: "literal" }))
    .toThrowError(expect.objectContaining({ code: "INVALID_INPUT" }));
  const second = f.registry.queryForPrincipal(principal, { cursor: first.nextCursor! });
  const found = [...items(first), ...items(second)];
  expect(new Set(found.map(item => item.id)).size).toBe(2);
  expect(found.find(item => item.title === "GPU 功耗异常")?.searchMatch).toEqual({ kind: "literal", matchedTerms: ["GPU", "功耗异常"], unmatchedTerms: [] });
});
