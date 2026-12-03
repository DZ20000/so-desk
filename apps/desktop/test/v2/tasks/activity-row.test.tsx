// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TaskRow } from "../../../src/renderer/features/tasks/TaskRow.js";
import { LatestReport } from "../../../src/renderer/features/tasks/LatestReport.js";
import { activateLocale } from "../../../src/renderer/i18n/index.js";
import { renderFeature, clearFeatureQueries } from "../settings/component-harness.js";
import { setupOverview, task } from "../overview/fixtures.js";
const report = { messageId: "prior-agent-report", sequence: 500, agentId: "prior-agent", agentName: "Agent Before",
  createdAt: "2026-11-24T11:59:00.000Z", contentPreview: "Verified the requested layout." };
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime("2026-11-24T12:00:00.000Z"); activateLocale("en"); });
afterEach(() => { cleanup(); clearFeatureQueries(); vi.useRealTimers(); });
describe("activity cards and report attribution", () => {
  it("keeps the current owner separate from the original report and uses sibling actions", () => {
    const value = { ...task("exact", { latestReport: report, agent: { id: "new-agent", name: "Agent Now", presence: "online", lastHeartbeatAt: report.createdAt } }), steps: [] };
    setupOverview([value]); const open = vi.fn(), plan = vi.fn();
    const entry = { task: value, projectId: "p", projectName: "Project", projectRoot: "C:/project" };
    const view = renderFeature(<TaskRow entry={entry} variant="activity" onOpen={open} onOpenPlan={plan} />);
    expect(view.container.querySelector(".tasks-row-owner")?.textContent).toBe("Agent Now");
    expect(view.container.querySelector(".tasks-latest-report-attribution")?.textContent).toMatch(/^Agent Before · /);
    expect(screen.getByText("No new report from the current Agent")).toBeTruthy();
    expect(view.container.querySelector("button button")).toBeNull();
    fireEvent.click(screen.getByTestId("task-entry")); expect(open).toHaveBeenCalledExactlyOnceWith(entry);
    fireEvent.click(screen.getByTestId("task-step-preview-trigger")); expect(plan).toHaveBeenCalledExactlyOnceWith(entry);
    expect(open).toHaveBeenCalledOnce();
  });
  it("labels a self-reported fallback without inventing a natural-language Agent message", () => {
    setupOverview([]); const value = task("fallback", { latestReport: null, currentStep: "Review exact bytes" });
    const view = renderFeature(<LatestReport task={value} />);
    expect(screen.getByText("Current step: Review exact bytes")).toBeTruthy();
    expect(view.container.querySelector("[data-source=reported-step]")).toBeTruthy();
    expect(view.container.querySelector(".tasks-latest-report-attribution")).toBeNull();
  });
  it("does not assign an unknown original author to the current owner", () => {
    setupOverview([]); const view = renderFeature(<LatestReport task={task("unknown", { latestReport: { ...report, agentId: null, agentName: null } })} ownerId="agent" />);
    expect(view.container.querySelector(".tasks-latest-report-attribution")?.textContent).toMatch(/^Unknown author · /);
  });
  it("renders a Markdown report preview as plain reading text", () => {
    setupOverview([]);
    const markdown = { ...report, contentPreview: "## Summary\n\n- Fixed **login** loop\n- Kept `drafts`.\n\nFirst line\nSecond line\n\n```ts\nconst x = 1;\n```" };
    const view = renderFeature(<LatestReport task={task("markdown", { latestReport: markdown })} />);
    expect(view.container.querySelector(".tasks-latest-report-content")?.textContent).toBe("Fixed login loop · Kept drafts. First line · Second line");
  });
  it.each(["en", "zh-CN"] as const)("never puts a newly received report in the future with a lagging %s clock", (locale) => {
    setupOverview([]);
    act(() => activateLocale(locale));
    const newest = { ...report, createdAt: "2026-11-24T12:00:05.000Z", contentPreview: "Keep this original English text." };
    const view = renderFeature(<LatestReport task={task("clock", { latestReport: newest })} />);
    const attribution = view.container.querySelector(".tasks-latest-report-attribution")?.textContent ?? "";
    expect(attribution).toMatch(locale === "en" ? /ago$/u : /前$/u);
    expect(attribution).not.toMatch(/\bin \d|后/u);
    expect(screen.getByText("Keep this original English text.")).toBeTruthy();
  });
  it("shows a short project label and keeps a waiting-ACK message out of waiting-for-you wording", () => {
    const value = task("saved", { status: "waiting-user", unreadUserMessageCount: 1, messageCount: 1, latestReport: report });
    setupOverview([value]); const entry = { task: value, projectId: "p", projectName: "C:/private/short-name", projectRoot: "C:/private/short-name" };
    renderFeature(<TaskRow entry={entry} variant="list" onOpen={() => {}} />);
    expect(screen.getByText("short-name")).toBeTruthy();
    expect(screen.queryByText("C:/private/short-name")).toBeNull();
    expect(screen.getByTestId("task-entry").getAttribute("data-recorded-status")).toBe("waiting-user");
    expect(screen.getByTestId("task-entry").getAttribute("aria-label")).not.toContain("Waiting for you");
  });
});
