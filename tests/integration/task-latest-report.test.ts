import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import type { DesktopTaskLatestReport, DesktopTaskSummary } from "../../packages/control-plane-contract/src/tasks.js";
import { taskLatestReportProjection } from "../../packages/control-plane/src/task-latest-report.js";
import { MAX_TASK_SNAPSHOT_BYTES, taskListItem } from "../../packages/control-plane/src/task-registry-model.js";
import { fixture } from "./task-registry-fixture.js";

const PRINCIPAL = "report-principal";

describe("latest real Agent report projection", () => {
  it("keeps the latest assistant sequence and its author through ownership, user, system, tool and heartbeat changes", async () => {
    const { workspace, registry, changes } = await fixture();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-08-20T12:00:00.000Z"));
    const task = registry.createTask({
      title: "Report continuity", status: "running", agentId: "former-owner", agentName: "Former Agent",
    }, PRINCIPAL, workspace, "agent", "former-session");
    registry.addAgentMessage(task.id, "First report", "assistant", "former-owner", "Former Agent", PRINCIPAL, "former-session");
    // Sequence, not wall-clock ordering, determines the latest message.
    vi.setSystemTime(new Date("2026-08-20T11:59:00.000Z"));
    const reported = registry.addAgentMessage(task.id, "The compatibility checks passed.", "assistant", "former-owner", "Former Agent", PRINCIPAL, "former-session");
    const message = reported.messages.at(-1)!;
    const expected: DesktopTaskLatestReport = {
      messageId: message.id, sequence: message.sequence, agentId: "former-owner", agentName: "Former Agent",
      createdAt: "2026-08-20T11:59:00.000Z", contentPreview: "The compatibility checks passed.",
    };
    expect(reported.task.latestReport).toEqual(expected);
    vi.setSystemTime(new Date("2026-08-20T12:01:00.000Z"));
    registry.closeSession(PRINCIPAL, "former-session", "Explicit handoff.");
    const claimed = registry.claimTask({
      taskId: task.id, agentId: "current-owner", agentName: "Current Agent", expectedCurrentAgentId: "former-owner",
    }, PRINCIPAL, "current-session");
    expect(claimed.agent).toMatchObject({ id: "current-owner", name: "Current Agent" });
    expect(claimed.latestReport).toEqual(expected);
    registry.addAgentMessage(task.id, "A later system event.", "system", "current-owner", "Current Agent", PRINCIPAL, "current-session");
    registry.addUserMessage(task.id, "Continue with the native checks.");
    const activity = registry.attachActivity({
      principalId: PRINCIPAL, sessionId: "current-session", toolName: "files.read", title: "Read validation source",
      category: "files", startedAt: new Date().toISOString(), projectRoot: workspace,
    });
    expect(activity.id).toBe(task.id);
    expect(activity.latestReport).toEqual(expected);
    const heartbeat = registry.heartbeat({ taskId: task.id, agentId: "current-owner" }, PRINCIPAL, "current-session");
    expect(heartbeat.task.latestReport).toEqual(expected);
    const beforeReads = changes.length;
    const detail = registry.detail(task.id, 1);
    expect(detail.messages[0]?.role).toBe("user");
    expect(detail.task.latestReport).toEqual(expected);
    expect(detail.task.lastActivityAt).toBe("2026-08-20T12:01:00.000Z");
    expect(detail.task.unreadUserMessageCount).toBe(1);
    expect(registry.snapshot().projects[0]?.tasks[0]?.latestReport).toEqual(expected);
    const inbox = registry.inboxForPrincipal(PRINCIPAL);
    expect(inbox.entries[0]?.task.latestReport).toEqual(expected);
    expect(inbox.entries[0]?.pendingUserMessages[0]?.acknowledgedAt).toBeNull();
    expect(changes).toHaveLength(beforeReads);
    expect(() => registry.addAgentMessage(task.id, "Stale owner", "assistant", "former-owner", "Former Agent", PRINCIPAL))
      .toThrowError(expect.objectContaining({ code: "POLICY_DENIED" }));
    expect(registry.requiredTask(task.id).latestReport).toEqual(expected);
  });

  it.each([
    { name: "short", content: "原生检查已通过。", preview: "原生检查已通过。" },
    { name: "exact limit", content: "a".repeat(360), preview: "a".repeat(360) },
    { name: "long ASCII", content: "b".repeat(8000), preview: "b".repeat(359) + "\u2026" },
    { name: "surrogate boundary", content: "界".repeat(358) + "🧪" + "尾".repeat(7400), preview: "界".repeat(358) + "\u2026" },
  ])("bounds $name in SQL and the DTO without changing the saved body", async ({ content, preview }) => {
    const { workspace, databasePath, registry } = await fixture();
    const task = registry.createTask({
      title: "Bounded report", agentId: "reporter", agentName: "Report Agent",
    }, PRINCIPAL, workspace);
    registry.addAgentMessage(task.id, content, "assistant", "reporter", "Report Agent", PRINCIPAL);
    const detail = registry.detail(task.id, 1);
    expect(detail.task.latestReport?.contentPreview).toBe(preview);
    expect(detail.task.latestReport!.contentPreview.length).toBeLessThanOrEqual(360);
    expect(/\p{Surrogate}/u.test(detail.task.latestReport!.contentPreview)).toBe(false);
    expect(detail.messages[0]?.content).toBe(content);
    expect(registry.snapshot().projects[0]?.tasks[0]?.latestReport).toEqual(detail.task.latestReport);
    const reader = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const row = reader.prepare("SELECT " + taskLatestReportProjection() + " FROM tasks t WHERE t.id = ?")
        .get(task.id) as { readonly latest_report_json: string };
      const raw = JSON.parse(row.latest_report_json) as DesktopTaskLatestReport;
      expect(Array.from(raw.contentPreview).length).toBeLessThanOrEqual(361);
      expect(Buffer.byteLength(row.latest_report_json, "utf8")).toBeLessThan(2500);
    } finally { reader.close(); }
  });

  it("distinguishes no assistant report from an older DTO and preserves nullable historical authors", async () => {
    const { workspace, databasePath, registry } = await fixture();
    const input = { title: "No report yet", agentId: "reporter", agentName: "Report Agent", idempotencyKey: "report-replay" };
    const task = registry.createTask(input, PRINCIPAL, workspace);
    registry.addUserMessage(task.id, "A user message is not an Agent report.");
    registry.addAgentMessage(task.id, "A system event is not a report.", "system", "reporter", "Report Agent", PRINCIPAL);
    const current = registry.requiredTask(task.id);
    expect(current.latestReport).toBeNull();
    expect(taskListItem(current)).toHaveProperty("latestReport", null);
    const { latestReport: omitted, ...legacyValue } = current;
    void omitted;
    const legacy: DesktopTaskSummary = legacyValue;
    expect(legacy.latestReport).toBeUndefined();
    expect(taskListItem(legacy)).not.toHaveProperty("latestReport");
    const sent = registry.addAgentMessage(task.id, "A retained legacy report.", "assistant", "reporter", "Report Agent", PRINCIPAL);
    const writer = new DatabaseSync(databasePath);
    try {
      writer.prepare("UPDATE task_messages SET agent_id = NULL, agent_name = NULL WHERE id = ?")
        .run(sent.task.latestReport!.messageId);
    } finally { writer.close(); }
    const repeated = registry.createTask(input, PRINCIPAL, workspace);
    expect(repeated.id).toBe(task.id);
    expect(repeated.agent).toMatchObject({ id: "reporter", name: "Report Agent" });
    expect(repeated.latestReport).toMatchObject({ agentId: null, agentName: null, contentPreview: "A retained legacy report." });
  });

  it("returns the same report in list pages, detail windows and the Agent inbox", async () => {
    const { workspace, registry } = await fixture();
    const expected = new Map<string, DesktopTaskLatestReport>();
    for (let index = 0; index < 3; index += 1) {
      const task = registry.createTask({
        title: "Paged report " + index, agentId: "reporter-" + index, agentName: "Agent " + index,
      }, PRINCIPAL, workspace);
      const reported = registry.addAgentMessage(
        task.id, "Report " + index, "assistant", "reporter-" + index, "Agent " + index, PRINCIPAL,
      );
      expected.set(task.id, reported.task.latestReport!);
      registry.addUserMessage(task.id, "A later operator message.");
    }
    const seen = new Set<string>();
    let offset: number | null = 0;
    while (offset !== null) {
      const page = registry.snapshotForPrincipal(PRINCIPAL, offset, 1);
      expect(page.totalTaskCount).toBe(3);
      expect(Buffer.byteLength(JSON.stringify(page, null, 2), "utf8")).toBeLessThanOrEqual(MAX_TASK_SNAPSHOT_BYTES);
      const tasks = page.projects.flatMap(project => project.tasks);
      expect(tasks).toHaveLength(1);
      const task = tasks[0]!;
      expect(seen.has(task.id)).toBe(false);
      seen.add(task.id);
      expect(task.latestReport).toEqual(expected.get(task.id));
      const detail = registry.detailForPrincipal(task.id, PRINCIPAL, 1);
      expect(detail.messages[0]?.role).toBe("user");
      expect(detail.task.latestReport).toEqual(task.latestReport);
      offset = page.nextOffset;
    }
    expect([...seen].sort()).toEqual([...expected.keys()].sort());
    for (const entry of registry.inboxForPrincipal(PRINCIPAL).entries) {
      expect(entry.task.latestReport).toEqual(expected.get(entry.task.id));
      expect(entry.pendingUserMessages[0]?.acknowledgedAt).toBeNull();
    }
  });

  it("keeps task principal and workspace read boundaries around the report", async () => {
    const { root, workspace, registry } = await fixture();
    const outside = join(root, "outside"); await mkdir(outside);
    const own = registry.createTask({ title: "Own", agentId: "own", agentName: "Own Agent" }, PRINCIPAL, workspace);
    const other = registry.createTask({ title: "Other", agentId: "other", agentName: "Other Agent" }, "other-principal", workspace);
    const external = registry.createTask({ title: "External", agentId: "external", agentName: "External Agent" }, "other-principal", outside);
    for (const [task, principal] of [[own, PRINCIPAL], [other, "other-principal"], [external, "other-principal"]] as const) {
      registry.addAgentMessage(task.id, task.title + " private report", "assistant", task.agent.id!, task.agent.name!, principal);
      registry.addUserMessage(task.id, "Pending instruction.");
    }
    const scoped = registry.snapshotForPrincipal(PRINCIPAL);
    expect(scoped.projects.flatMap(project => project.tasks).map(task => task.id)).toEqual([own.id]);
    expect(JSON.stringify(scoped)).not.toContain("Other private report");
    expect(JSON.stringify(registry.inboxForPrincipal(PRINCIPAL))).not.toContain("Other private report");
    // Foreign-principal reads deliberately conceal whether the task exists.
    expect(() => registry.detailForPrincipal(other.id, PRINCIPAL))
      .toThrowError(expect.objectContaining({ code: "TASK_NOT_FOUND", status: 404 }));
    expect(registry.snapshotForWorkspace(workspace).projects.flatMap(project => project.tasks).map(task => task.id).sort())
      .toEqual([own.id, other.id].sort());
    expect(() => registry.detailForWorkspace(external.id, workspace))
      .toThrowError(expect.objectContaining({ code: "PATH_ESCAPE" }));
  });
});
