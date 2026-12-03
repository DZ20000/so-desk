// @vitest-environment jsdom
import "../settings/component-harness.js";
import { describe, expect, it } from "vitest";
import { filterBrowserEntries, shortProjectName } from "../../../src/renderer/features/tasks/browser-view-model.js";
import { DEFAULT_BROWSER_FILTERS } from "../../../src/renderer/features/tasks/ui-state.js";
import { task } from "../overview/fixtures.js";

describe("Task browser business-time window", () => {
  it("defaults to a 72-hour window and never lets a new heartbeat revive old business activity", () => {
    const now = Date.parse("2026-11-24T12:00:00.000Z");
    const entry = (id: string, age: number) => ({ projectId: "project", projectName: "Project", projectRoot: "C:/Projects/project",
      task: task(id, { updatedAt: new Date(now - age).toISOString(), lastActivityAt: new Date(now - age).toISOString(),
        agent: { id: "agent", name: "Agent", presence: "online", lastHeartbeatAt: new Date(now).toISOString() } }) });
    const hour = 3_600_000;
    const entries = [entry("inside", 72 * hour - 1), entry("boundary", 72 * hour), entry("outside", 72 * hour + 1)];
    const original = JSON.stringify(entries);
    expect(DEFAULT_BROWSER_FILTERS.lane).toBe("recent");
    expect(filterBrowserEntries(entries, DEFAULT_BROWSER_FILTERS, {}, now).map(entry => entry.task.id)).toEqual(["inside", "boundary"]);
    expect(filterBrowserEntries(entries, { ...DEFAULT_BROWSER_FILTERS, lane: "all" }, {}, now)).toHaveLength(3);
    expect(filterBrowserEntries(entries, DEFAULT_BROWSER_FILTERS, { inside: true }, now).map(entry => entry.task.id)).toEqual(["boundary"]);
    expect(filterBrowserEntries(entries, { ...DEFAULT_BROWSER_FILTERS, lane: "collapsed" }, { inside: true }, now).map(entry => entry.task.id)).toEqual(["inside"]);
    const waiting = entries.map(entry => ({ ...entry, task: { ...entry.task, status: "waiting-user" as const } }));
    expect(filterBrowserEntries(waiting, { ...DEFAULT_BROWSER_FILTERS, lane: "attention" }, {}, now).map(entry => entry.task.id)).toEqual(["inside", "boundary"]);
    expect(JSON.stringify(entries)).toBe(original);
  });
  it("shows a short name for saved absolute paths without changing ordinary project names", () => {
    expect(shortProjectName("C:/Projects/Project Alpha/")).toBe("Project Alpha");
    expect(shortProjectName("C:\\Projects\\Project Beta\\")).toBe("Project Beta");
    expect(shortProjectName("/home/example/project")).toBe("project");
    expect(shortProjectName("Research / Design")).toBe("Research / Design");
  });
});
