// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DesktopTaskExecution } from "../../../src/shared.js";
import { SidebarTaskRow } from "../../../src/renderer/app/shell/SidebarTaskRow.js";
import { TaskExecutionClock, formatExecutionDuration } from "../../../src/renderer/features/tasks/TaskExecutionClock.js";
import { activateLocale } from "../../../src/renderer/i18n/index.js";
import { setupOverview, task } from "../overview/fixtures.js";
import { clearFeatureQueries, renderFeature } from "../settings/component-harness.js";

const NOW = Date.parse("2026-11-30T08:10:00.000Z");
function execution(patch: Partial<DesktopTaskExecution> = {}): DesktopTaskExecution {
  return { id: "round-1", agentId: "agent-test", source: "observed-tools", nativeTurnId: null, state: "running", reason: null,
    startedAt: new Date(NOW - 522000).toISOString(), elapsedMs: 0, runningSince: new Date(NOW - 522000).toISOString(),
    runningUntil: new Date(NOW + 300000).toISOString(), lastObservedAt: new Date(NOW).toISOString(), endedAt: null, ...patch };
}
function surfaces(value: DesktopTaskExecution | null) {
  const entry = { task: task("clock-task", { execution: value }), projectId: "project", projectName: "Project", projectRoot: "C:/Projects/example" };
  return <><SidebarTaskRow entry={entry} currentId={entry.task.id} pinned={false} onOpen={() => {}} onPin={() => {}} />
    <TaskExecutionClock execution={value} /></>;
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); setupOverview([]); });
afterEach(() => { cleanup(); clearFeatureQueries(); vi.useRealTimers(); });

it.each(["en", "zh-CN"] as const)("shares elapsed time across sidebar and conversation, freezes a pause, and starts a fresh round in %s", locale => {
  activateLocale(locale);
  const view = renderFeature(surfaces(execution()));
  const clocks = () => screen.getAllByTestId("task-execution-clock");
  expect(clocks()).toHaveLength(2);
  for (const clock of clocks()) {
    expect(clock.textContent).toContain("08:42");
    expect(clock.dataset.executionSource).toBe("observed-tools");
    expect(clock.getAttribute("title")).toContain(locale === "en" ? "native Chat turn start is unavailable" : "尚未取得原生 Chat 轮次起点");
  }
  act(() => { vi.advanceTimersByTime(2000); });
  for (const clock of clocks()) expect(clock.textContent).toContain("08:44");
  const paused = execution({ state: "paused", reason: "task-paused", elapsedMs: 524000, runningSince: null, runningUntil: null });
  view.rerender(surfaces(paused));
  act(() => { vi.advanceTimersByTime(90000); });
  for (const clock of clocks()) { expect(clock.textContent).toContain("08:44"); expect(clock.dataset.executionState).toBe("paused"); }
  view.rerender(surfaces({ ...paused, state: "running", reason: null, runningSince: new Date().toISOString(), runningUntil: new Date(Date.now() + 300000).toISOString() }));
  act(() => { vi.advanceTimersByTime(2000); });
  for (const clock of clocks()) expect(clock.textContent).toContain("08:46");
  const next = new Date().toISOString();
  view.rerender(surfaces(execution({ id: "round-2", startedAt: next, runningSince: next, runningUntil: new Date(Date.now() + 300000).toISOString(), lastObservedAt: next })));
  act(() => { vi.advanceTimersByTime(1000); });
  for (const clock of clocks()) expect(clock.textContent).toContain("00:01");
});

it("freezes expired work and distinguishes missing evidence from a verified native start", () => {
  const view = renderFeature(surfaces(execution({ runningUntil: new Date(NOW + 1000).toISOString() })));
  act(() => { vi.advanceTimersByTime(4000); });
  for (const clock of screen.getAllByTestId("task-execution-clock")) {
    expect(clock.textContent).toContain("08:43");
    expect(clock.dataset.executionState).toBe("offline");
    expect(clock.getAttribute("title")).toContain("5 minutes");
  }
  view.rerender(surfaces(null));
  expect(screen.getByTestId("task-execution-clock").textContent).toContain("No current execution evidence");
  view.rerender(surfaces(execution({ source: "native-turn", nativeTurnId: "verified-provider-turn" })));
  const top = screen.getAllByTestId("task-execution-clock").at(-1)!;
  expect(top.textContent).toContain("This turn");
  expect(top.getAttribute("title")).toContain("verified native turn start");
  expect(formatExecutionDuration(3723000)).toBe("1:02:03");
});
