import { describe, expect, it } from "vitest";
import { validateTaskLatestReport } from "../../../src/renderer/task-latest-report-integrity.js";
import { assertTaskDetailIntegrity } from "../../../src/renderer/task-detail-integrity.js";
import { TaskWorkspaceSnapshotAssembler } from "../../../src/renderer/task-workspace-pagination.js";
import type { DesktopTaskLatestReport, DesktopTaskWorkspaceSnapshot } from "../../../src/shared.js";
import { detail, message } from "../tasks-domain/fixtures.js";
const report: DesktopTaskLatestReport = { messageId: "original-report", sequence: 901, agentId: null, agentName: null,
  createdAt: "2026-11-24T12:00:00.000Z", contentPreview: "Original report" };
function page(value: unknown): DesktopTaskWorkspaceSnapshot {
  const item = { ...detail("task").task, summaryPreview: "", messageCount: 1, latestReport: value as DesktopTaskLatestReport };
  return { schemaVersion: "scr.task-workspace/v1", generatedAt: report.createdAt, revision: 1, offset: 0, limit: 64,
    totalTaskCount: 1, totalProjectCount: 1, nextOffset: null, projects: [{ id: "p", name: "P", root: "C:/project", status: "active",
      taskCount: 1, activeTaskCount: 1, attentionTaskCount: 0, onlineAgentCount: 1, updatedAt: report.createdAt, tasks: [item] }] };
}
describe("optional latest report IPC boundaries", () => {
  it.each([undefined, null, report])("accepts legacy absence and valid reports independently of retained message count", value => {
    expect(() => validateTaskLatestReport(value)).not.toThrow();
    expect(new TaskWorkspaceSnapshotAssembler().addPage(page(value)).kind).toBe("complete");
    const source = detail("task", [message("task", 901, "retained", { role: "assistant" })]);
    const task = { ...source.task, ...(value === undefined ? {} : { latestReport: value }) };
    expect(() => assertTaskDetailIntegrity("task", { ...source, task })).not.toThrow();
  });
  it.each([
    { ...report, messageId: "" }, { ...report, sequence: 0 }, { ...report, sequence: 1.5 },
    { ...report, agentId: 123 }, { ...report, agentName: undefined }, { ...report, createdAt: "invalid" },
    { ...report, contentPreview: "x".repeat(361) }, { ...report, contentPreview: "\ud83d" },
    { ...report, contentPreview: ["not text"] }, [],
  ])("rejects malformed reports at both workspace and detail entry points", value => {
    expect(() => new TaskWorkspaceSnapshotAssembler().addPage(page(value))).toThrow("latest report");
    const source = detail("task");
    expect(() => assertTaskDetailIntegrity("task", { ...source, task: { ...source.task, latestReport: value as DesktopTaskLatestReport } })).toThrow("latest report");
  });
  it("accepts 360 UTF-16 units without splitting an actual emoji", () => {
    expect(() => validateTaskLatestReport({ ...report, contentPreview: "x".repeat(358) + "🧭" })).not.toThrow();
  });
});
