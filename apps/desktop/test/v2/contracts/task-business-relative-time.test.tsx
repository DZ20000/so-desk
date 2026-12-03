// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StatusLine } from "../../../src/renderer/features/tasks/StatusLine.js";
import { statusLineModel } from "../../../src/renderer/features/tasks/status-line.js";
import { TaskRow } from "../../../src/renderer/features/tasks/TaskRow.js";
import { activateLocale, formatRelative, useNow } from "../../../src/renderer/i18n/index.js";
import { detail } from "../tasks-domain/fixtures.js";
import { setupOverview, task } from "../overview/fixtures.js";
import { clearFeatureQueries, renderFeature } from "../settings/component-harness.js";

const START = Date.parse("2026-11-24T15:00:00.000Z");
const VARIANTS = ["browser", "overview", "simple", "sidebar"] as const;

function ClockWitness() {
  const now = useNow(5000), sidebarNow = useNow(10_000);
  return <output data-testid="business-clock-witness" data-now={now} data-sidebar-now={sidebarNow}>
    {formatRelative(START + 30_000, now)}
  </output>;
}

function surfaces(at: string) {
  const value = task("business-time-fixture", { lastActivityAt: at, updatedAt: at });
  const source = detail(value.id);
  const current = { ...source, task: { ...source.task, lastActivityAt: at, updatedAt: at } };
  const model = statusLineModel(current, null, Date.now());
  const entry = { task: value, projectId: source.task.projectId, projectName: source.task.projectName, projectRoot: source.task.projectRoot };
  return <><ClockWitness /><StatusLine model={model} onShowPending={() => {}} />
    {VARIANTS.map(variant => <TaskRow key={variant} entry={entry} variant={variant} onOpen={() => {}} />)}</>;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  setupOverview([]);
});
afterEach(() => { cleanup(); clearFeatureQueries(); vi.useRealTimers(); });

it.each(["en", "zh-CN"] as const)("keeps a newly received past business event out of the future between real shared-clock ticks in %s", locale => {
  activateLocale(locale);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
  const view = renderFeature(surfaces(new Date(START - 60_000).toISOString()));
  act(() => { vi.advanceTimersByTime(2000); });
  const eventAt = Date.now() - 250;
  const timestamp = new Date(eventAt).toISOString();
  expect(eventAt).toBeLessThan(Date.now());
  // This is the native counterexample: the real shared clock still precedes an already observed event.
  expect(screen.getByTestId("business-clock-witness").getAttribute("data-now")).toBe(String(START));
  expect(screen.getByTestId("business-clock-witness").getAttribute("data-sidebar-now")).toBe(String(START));
  expect(formatRelative(eventAt, START)).toBe(format.format(2, "second"));
  view.rerender(surfaces(timestamp));

  const immediate = format.format(-1, "second");
  expect(screen.getByTestId("task-status-line").textContent).toContain(immediate);
  for (const row of screen.getAllByTestId("task-entry")) {
    const time = (row.closest(".tasks-row-card") ?? row).querySelector("time");
    if (row.dataset.variant === "sidebar") {
      expect(row.querySelector(".tasks-row-age")?.getAttribute("title")).toContain(immediate);
    } else {
      expect(time?.getAttribute("datetime")).toBe(timestamp);
      expect(time?.getAttribute("title")).toContain(immediate);
      expect(time?.getAttribute("aria-label")).toContain(immediate);
      expect(time?.textContent).toContain(immediate);
    }
  }
  // A genuine future value still uses the unmodified shared formatter.
  expect(screen.getByTestId("business-clock-witness").textContent?.trim()).toBe(format.format(30, "second"));

  act(() => { vi.advanceTimersByTime(3000); });
  expect(screen.getByTestId("task-status-line").textContent).toContain(format.format(-3, "second"));
  act(() => { vi.advanceTimersByTime(5000); });
  expect(screen.getByTestId("task-status-line").textContent).toContain(format.format(-8, "second"));
  for (const row of screen.getAllByTestId("task-entry")) {
    if (row.dataset.variant === "sidebar") {
      expect(row.querySelector(".tasks-row-age")?.getAttribute("title")).toContain(format.format(-8, "second"));
    } else {
      expect((row.closest(".tasks-row-card") ?? row).querySelector("time")?.getAttribute("datetime")).toBe(timestamp);
      expect((row.closest(".tasks-row-card") ?? row).querySelector("time")?.getAttribute("title")).toContain(format.format(-8, "second"));
    }
  }
});
