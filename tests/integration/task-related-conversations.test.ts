import { expect, it, vi } from "vitest";
import type { DesktopTaskDetail, DesktopTaskSummary } from "../../packages/control-plane-contract/src/index.js";
import { TaskRegistry } from "../../packages/control-plane/src/task-registry.js";
import { createTaskTools } from "../../packages/control-plane/src/task-tools.js";
import { CAPABILITIES, createPrincipal, PolicyEngine } from "../../packages/runtime-core/src/index.js";
import { ToolCatalog } from "../../packages/toolkit/src/index.js";
import { openTaskRelatedConversation, registerTaskRelatedConversation } from "../../apps/runtime-host/src/task-related-open.js";
import { fixture } from "./task-registry-fixture.js";

const codex = { kind: "codex", url: "codex://threads/01234567-89ab-cdef-0123-456789abcdef", title: "Local development" };
const chatgpt = { kind: "chatgpt", url: "https://chatgpt.com/c/fedcba98-7654-3210-fedc-ba9876543210", title: "Design review" };

it("lets the local operator register a verified link without acting as the online Agent", async () => {
  const { registry, workspace } = await fixture();
  const task = registry.createTask({ title: "Existing live conversation", agentId: "online-owner" }, "principal", workspace, "agent", "owner-session");
  const before = registry.detail(task.id), projects = registry.snapshot().projects;
  const active = { registerTaskRelatedConversation: registry.registerRelatedConversation.bind(registry), taskDetail: registry.detail.bind(registry) };
  const links = registerTaskRelatedConversation(active, { taskId: task.id, relatedConversation: chatgpt });
  expect(links).toMatchObject([chatgpt]);
  expect(registry.detail(task.id).relatedConversations).toEqual(links);
  expect(registry.detail(task.id).task).toEqual(before.task);
  expect(registry.detail(task.id).messages).toEqual(before.messages);
  expect(registry.snapshot().projects).toEqual(projects);
  expect(() => registerTaskRelatedConversation(active, { taskId: task.id, relatedConversation: { ...chatgpt, url: "https://example.com/" } })).toThrow(/valid Codex or ChatGPT/);
  expect(() => registerTaskRelatedConversation(active, { taskId: task.id, relatedConversation: chatgpt, agentId: "online-owner" })).toThrow(/registration is invalid/);
  const catalog = new ToolCatalog(createTaskTools(registry, workspace, "work"), new PolicyEngine(), "test");
  await expect(catalog.invoke("tasks.related.register", { principal: createPrincipal("principal", CAPABILITIES, ["work"]) }, { taskId: task.id, relatedConversation: codex })).rejects.toMatchObject({ code: "TOOL_NOT_FOUND" });
  expect(registry.detail(task.id).relatedConversations).toEqual(links);
  const launch = vi.fn(async (_url: string) => undefined);
  await openTaskRelatedConversation(active, { taskId: task.id, url: chatgpt.url }, launch);
  expect(launch).toHaveBeenCalledExactlyOnceWith(chatgpt.url);
});

it("records actual Task use, deduplicates canonical addresses and persists recency after reopening", async () => {
  const { registry, workspace, databasePath } = await fixture();
  const catalog = new ToolCatalog(createTaskTools(registry, workspace, "work"), new PolicyEngine(), "test");
  const context = { principal: createPrincipal("principal", CAPABILITIES, ["work"]), sessionId: "session" };
  const agent = { agentId: "local-owner", agentName: "Local owner" };
  vi.useFakeTimers({ toFake: ["Date"] });
  const now = "2026-11-28T00:00:00.000Z";
  vi.setSystemTime(now);
  const task = await catalog.invoke("tasks.create", context, {
    title: "Project delivery", ...agent, relatedConversation: codex,
  }) as DesktopTaskSummary;
  const originalDetail = await catalog.invoke("tasks.get", context, { taskId: task.id }) as DesktopTaskDetail;
  expect(originalDetail.relatedConversations).toEqual([{ ...codex, lastUsedAt: now }]);

  await catalog.invoke("tasks.claim", { ...context, sessionId: "next" }, {
    taskId: task.id, ...agent,
    relatedConversation: { ...chatgpt, url: chatgpt.url.replace("/c/", "/g/g-p-project/c/") + "?model=example#fragment" },
  });
  const claimedDetail = await catalog.invoke("tasks.get", context, { taskId: task.id }) as DesktopTaskDetail;
  expect(claimedDetail.relatedConversations?.map(entry => entry.url)).toEqual([chatgpt.url, codex.url]);

  await catalog.invoke("tasks.heartbeat", context, {
    taskId: task.id, ...agent, relatedConversation: { ...codex, title: "Renamed conversation", url: codex.url + "/" },
  });
  await expect(catalog.invoke("tasks.heartbeat", context, {
    taskId: task.id, agentId: "another-owner", relatedConversation: chatgpt,
  })).rejects.toMatchObject({ code: "POLICY_DENIED" });
  await expect(catalog.invoke("tasks.create", context, {
    title: "Rejected Task", relatedConversation: { ...chatgpt, url: chatgpt.url.replace(".com/", ".com@evil.example/") },
  })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  expect(registry.snapshot().projects.flatMap(project => project.tasks).map(entry => entry.id)).toEqual([task.id]);

  const reopened = new TaskRegistry({ databasePath });
  try {
    const detail = reopened.detailForPrincipal(task.id, "principal");
    expect(detail.relatedConversations).toEqual([
      { ...codex, title: "Renamed conversation", lastUsedAt: "2026-11-28T00:00:00.002Z" },
      { ...chatgpt, lastUsedAt: "2026-11-28T00:00:00.001Z" },
    ]);
    expect(detail.task.updatedAt).toBe(task.updatedAt);
    expect(detail.messages).toEqual(originalDetail.messages);
    expect(() => reopened.detailForPrincipal(task.id, "another-principal")).toThrow(expect.objectContaining({ code: "TASK_NOT_FOUND" }));
    await expect(catalog.invoke("tasks.related.open", context, { taskId: task.id, url: codex.url })).rejects.toBeDefined();
    const launch = vi.fn(async (_url: string) => undefined);
    await expect(openTaskRelatedConversation({ taskDetail: reopened.detail.bind(reopened) }, {
      taskId: task.id, url: "https://example.org/",
    }, launch)).rejects.toMatchObject({ code: "POLICY_DENIED" });
    expect(launch).not.toHaveBeenCalled();
    await openTaskRelatedConversation({ taskDetail: reopened.detail.bind(reopened) }, { taskId: task.id, url: codex.url }, launch);
    await openTaskRelatedConversation({ taskDetail: reopened.detail.bind(reopened) }, { taskId: task.id, url: chatgpt.url }, launch);
    expect(launch.mock.calls).toEqual([[codex.url], [chatgpt.url]]);
  } finally {
    reopened.close();
  }
});
