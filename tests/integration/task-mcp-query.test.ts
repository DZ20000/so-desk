import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CAPABILITIES, createPrincipal, MIN_RESPONSE_BUDGET, MAX_RESPONSE_BUDGET, PolicyEngine } from "../../packages/runtime-core/src/index.js";
import { jsonResponseSize, mcpPrimaryResponse } from "../../packages/runtime-core/src/response-budget.js";
import { ToolCatalog } from "../../packages/toolkit/src/index.js";
import { createTaskTools } from "../../packages/control-plane/src/task-tools.js";
import type { TaskListPage, TaskListQuery } from "../../packages/control-plane-contract/src/index.js";
import { fixture } from "./task-registry-fixture.js";

const PRINCIPAL = "search-owner";
const NOW = "2026-11-26T00:00:00.000Z";
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
const ids = (page: TaskListPage) => page.projects.flatMap(project => project.tasks.map(task => task.id));
const items = (page: TaskListPage) => page.projects.flatMap(project => project.tasks);
function budget(page: TaskListPage) {
  const size = jsonResponseSize(mcpPrimaryResponse(page));
  expect(size.utf8Bytes).toBeLessThanOrEqual(Math.floor(page.responseBudget.maxBytes / 2));
  expect(size.estimatedTokens).toBeLessThanOrEqual(Math.floor(page.responseBudget.maxEstimatedTokens / 2));
}
function token(page: TaskListPage) { return JSON.parse(Buffer.from(page.nextCursor!, "base64url").toString("utf8")) as unknown; }

describe("Task MCP search, projection and complete bounded pagination", () => {
  it("keeps all 246 large tasks reachable across 20 projects without oversized or cut records", async () => {
    const f = await fixture(), roots: string[] = [];
    for (let p = 0; p < 20; p++) { const root = join(f.workspace, "project-" + p); await mkdir(root); roots.push(root); }
    const saved: string[] = [];
    for (let i = 0; i < 246; i++) {
      const task = f.registry.createTask({
        title: "Task " + i + ' 中文 " \\ '.repeat(20), summary: "Long summary " + "文".repeat(1900), status: "succeeded",
      }, PRINCIPAL, roots[i % roots.length]!);
      saved.push(task.id);
    }
    const result: string[] = [];
    let cursor: string | null = "start", calls = 0;
    while (cursor !== null) {
      const page: TaskListPage = f.registry.queryForPrincipal(PRINCIPAL, { cursor, limit: 100, maxBytes: 16_384, maxEstimatedTokens: 4096 });
      expect(page.totalTaskCount).toBe(246); expect(page.totalProjectCount).toBe(20);
      expect(page.limit).toBeGreaterThan(0); expect(page.limit).toBeLessThanOrEqual(100);
      expect(page.projects.every(project => !("root" in project))).toBe(true);
      expect(items(page).every(item => !("summary" in item) && !("agent" in item) && !("latestReport" in item))).toBe(true);
      budget(page); result.push(...ids(page)); cursor = page.nextCursor;
      expect(++calls).toBeLessThan(247);
    }
    expect(new Set(result).size).toBe(246); expect(new Set(result)).toEqual(new Set(saved));
    const full = f.registry.queryForPrincipal(PRINCIPAL, { limit: 1, detail: "summary", ...MAX_RESPONSE_BUDGET });
    expect(items(full)[0]!.summary).toBe("Long summary " + "文".repeat(1900));
    expect(f.registry.snapshotForPrincipal(PRINCIPAL).projects[0]!.tasks[0]).toHaveProperty("agent");
  }, 60_000);

  it("AND-matches title, summary and older retained messages with short actual evidence", async () => {
    const f = await fixture();
    const found = f.registry.createTask({ title: "GPU review", summary: "renderer geometry", status: "running" }, PRINCIPAL, f.workspace);
    f.registry.addUserMessage(found.id, "Historic needle " + "中".repeat(400));
    f.registry.addUserMessage(found.id, "A later unrelated message");
    f.registry.createTask({ title: "GPU only", summary: "unrelated" }, PRINCIPAL, f.workspace);
    const page = f.registry.queryForPrincipal(PRINCIPAL, { query: "  GPU\tgeometry  needle ", projectId: found.projectId, status: "running" });
    expect(ids(page)).toEqual([found.id]);
    const evidence = items(page)[0]!.matchEvidence!;
    expect(evidence.map(item => item.field)).toEqual(["title", "summary", "message"]);
    expect(evidence.every(item => item.excerpt.toLowerCase().includes(item.term.toLowerCase()))).toBe(true);
    expect(evidence[2]).toMatchObject({ truncated: true, messageSequence: 2 });
    expect(evidence[2]!.excerpt.length).toBeLessThanOrEqual(160);
    budget(page);
    expect(ids(f.registry.queryForPrincipal(PRINCIPAL, { query: "%_wildcards" }))).toEqual([]);
    const unicode = f.registry.createTask({ title: "İ".repeat(50) + "needle" }, PRINCIPAL, f.workspace);
    const unicodeHit = items(f.registry.queryForPrincipal(PRINCIPAL, { query: "needle" })).find(item => item.id === unicode.id)!;
    expect(unicodeHit.matchEvidence?.[0]?.excerpt).toContain("needle");
  });

  it("filters updatedAt inclusively and returns no unrelated project metadata for no matches", async () => {
    const f = await fixture();
    const first = f.registry.createTask({ title: "Earlier" }, PRINCIPAL, f.workspace);
    vi.setSystemTime("2026-11-26T01:00:00.000Z");
    const last = f.registry.createTask({ title: "Later" }, PRINCIPAL, f.workspace);
    expect(ids(f.registry.queryForPrincipal(PRINCIPAL, { updatedAfter: last.updatedAt, updatedBefore: last.updatedAt }))).toEqual([last.id]);
    expect(ids(f.registry.queryForPrincipal(PRINCIPAL, { updatedBefore: first.updatedAt }))).toEqual([first.id]);
    const empty = f.registry.queryForPrincipal(PRINCIPAL, { query: "nothing matches here" });
    expect(empty).toMatchObject({ limit: 0, totalTaskCount: 0, totalProjectCount: 0, projects: [], nextOffset: null, nextCursor: null });
    budget(empty);
  });

  it("retains legacy activity order, offset and archived paging while cursor order is explicit", async () => {
    const f = await fixture();
    for (let i = 0; i < 10; i++) f.registry.createTask({ title: "Task " + i, status: i % 2 === 0 ? "running" : "succeeded" }, PRINCIPAL, f.workspace);
    const expected = f.registry.snapshotForPrincipal(PRINCIPAL, 0, 100).projects.flatMap(project => project.tasks.map(task => task.id));
    const seen: string[] = []; let offset: number | null = 0;
    while (offset !== null) {
      const page = f.registry.queryForPrincipal(PRINCIPAL, { offset, limit: 3 });
      expect(page.order).toBe("activity"); expect(page.nextCursor).toBeNull(); seen.push(...ids(page)); offset = page.nextOffset;
    }
    expect(seen).toEqual(expected);
    expect(f.registry.queryForPrincipal(PRINCIPAL, { cursor: "start" }).order).toBe("created-desc");
    const terminal = f.registry.requiredTask(expected.find(id => f.registry.requiredTask(id).status === "succeeded")!);
    f.registry.organizeTasks({ mode: "apply", operation: "archive", projectId: terminal.projectId, tasks: [{ taskId: terminal.id, expectedUpdatedAt: terminal.updatedAt }] });
    expect(ids(f.registry.queryForPrincipal(PRINCIPAL, { archiveFilter: "archived" }))).toEqual([terminal.id]);
    expect(f.registry.queryForPrincipal(PRINCIPAL, { archiveFilter: "all" }).totalTaskCount).toBe(10);
  });

  it("does not mix in concurrent new tasks or reorder after activity updates during cursor traversal", async () => {
    const f = await fixture(), saved: string[] = [];
    for (let i = 0; i < 8; i++) saved.push(f.registry.createTask({ title: "Original " + i }, PRINCIPAL, f.workspace).id);
    let page = f.registry.queryForPrincipal(PRINCIPAL, { cursor: "start", limit: 2 });
    const seen = [...ids(page)], initialCursor = page.nextCursor!;
    // Same timestamp tests the insertion watermark, not only timestamp comparison.
    const newTask = f.registry.createTask({ title: "Inserted later with same timestamp" }, PRINCIPAL, f.workspace);
    vi.setSystemTime("2026-11-26T02:00:00.000Z");
    f.registry.addUserMessage(saved[0]!, "Activity must not reorder creation traversal");
    while (page.nextCursor !== null) {
      page = f.registry.queryForPrincipal(PRINCIPAL, { cursor: page.nextCursor, limit: 2, maxBytes: 16_384 });
      seen.push(...ids(page));
    }
    expect(new Set(seen)).toEqual(new Set(saved)); expect(seen).not.toContain(newTask.id);
    expect(() => f.registry.queryForPrincipal(PRINCIPAL, { cursor: initialCursor, query: "different" })).toThrowError(expect.objectContaining({ code: "INVALID_INPUT" }));
    expect(() => f.registry.queryForPrincipal("other", { cursor: initialCursor })).toThrowError(expect.objectContaining({ code: "INVALID_INPUT" }));
    const missingTime = JSON.parse(Buffer.from(initialCursor, "base64url").toString("utf8")) as { after: { createdAt?: string } };
    delete missingTime.after.createdAt;
    expect(() => f.registry.queryForPrincipal(PRINCIPAL, { cursor: Buffer.from(JSON.stringify(missingTime)).toString("base64url") }))
      .toThrowError(expect.objectContaining({ code: "INVALID_INPUT" }));
  });

  it("does not leak other principals through matches, counts, evidence, projects or cursor watermarks", async () => {
    const f = await fixture();
    const a = f.registry.createTask({ title: "Owned alpha" }, PRINCIPAL, f.workspace);
    f.registry.createTask({ title: "Owned beta" }, PRINCIPAL, f.workspace);
    const before = f.registry.queryForPrincipal(PRINCIPAL, { cursor: "start", limit: 1 });
    const hidden = f.registry.createTask({ title: "Secret keyword", summary: "private" }, "other", f.workspace);
    f.registry.addUserMessage(hidden.id, "hidden-history");
    const after = f.registry.queryForPrincipal(PRINCIPAL, { cursor: "start", limit: 1 });
    expect(token(after)).toEqual(token(before)); expect(after.totalTaskCount).toBe(2);
    const empty = f.registry.queryForPrincipal(PRINCIPAL, { query: "hidden-history" });
    expect(empty).toMatchObject({ totalTaskCount: 0, totalProjectCount: 0, projects: [] });
    expect(JSON.stringify(f.registry.queryForPrincipal(PRINCIPAL, { detail: "full" }))).not.toContain(hidden.id);
    expect(() => f.registry.detailForPrincipal(hidden.id, PRINCIPAL)).toThrowError(expect.objectContaining({ code: "TASK_NOT_FOUND" }));
    const emptyCursor = f.registry.queryForPrincipal("empty-owner", { cursor: "start" });
    expect(emptyCursor.nextCursor).toBeNull(); expect(emptyCursor.totalProjectCount).toBe(0);
    expect(ids(f.registry.queryForPrincipal(PRINCIPAL))).toContain(a.id);
  });

  it("fails explicitly for an oversized complete first item instead of silently skipping it", async () => {
    const f = await fixture();
    f.registry.createTask({ title: "Large detail", summary: "中".repeat(2000) }, PRINCIPAL, f.workspace);
    expect(() => f.registry.queryForPrincipal(PRINCIPAL, { detail: "summary", ...MIN_RESPONSE_BUDGET }))
      .toThrowError(expect.objectContaining({ code: "POLICY_DENIED", details: expect.objectContaining({ requiredBytes: expect.any(Number) }) }));
    expect(f.registry.queryForPrincipal(PRINCIPAL, { detail: "minimal" }).limit).toBe(1);
  });

  it("keeps tasks.read authorization and validates new filters at the public tool boundary", async () => {
    const f = await fixture();
    const task = f.registry.createTask({ title: "Find me" }, PRINCIPAL, f.workspace);
    const catalog = new ToolCatalog(createTaskTools(f.registry, f.workspace, "work"), new PolicyEngine(), "test");
    const reader = { principal: createPrincipal(PRINCIPAL, CAPABILITIES, ["work"]), sessionId: "read" };
    const result = await catalog.invoke("tasks.list", reader, { query: "Find", detail: "minimal", limit: 100 }) as TaskListPage;
    expect(ids(result)).toEqual([task.id]); expect(result.responseBudget.scope).toBe("call-tool-result");
    await expect(catalog.invoke("tasks.list", { principal: createPrincipal(PRINCIPAL, [], ["work"]), sessionId: "none" }, {})).rejects.toBeDefined();
    for (const input of [
      { updatedAfter: "yesterday" }, { updatedAfter: "2026-11-27T00:00:00Z", updatedBefore: NOW },
      { query: "one two three four five six seven eight nine" }, { cursor: "bad value" },
      { maxBytes: MIN_RESPONSE_BUDGET.maxBytes - 1 }, { maxEstimatedTokens: MIN_RESPONSE_BUDGET.maxEstimatedTokens - 1 },
      { detail: "everything" }, { cursor: "start", offset: 1 },
    ]) await expect(catalog.invoke("tasks.list", reader, input)).rejects.toBeDefined();
  });
});
