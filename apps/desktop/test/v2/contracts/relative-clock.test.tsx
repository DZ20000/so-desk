// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { activateLocale, formatRelative, useNow } from "../../../src/renderer/i18n/index.js";

const START = Date.parse("2026-09-01T10:00:00.000Z");

function Clock({ id, intervalMs, revision, eventAt }: {
  readonly id: string;
  readonly intervalMs: number;
  readonly revision: number;
  readonly eventAt: number;
}) {
  const now = useNow(intervalMs);
  return <output data-testid={id} data-now={now} data-revision={revision}>{formatRelative(eventAt, now)}</output>;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  activateLocale("en");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("keeps shared relative clocks advancing while unrelated React updates occur faster than their period", () => {
  const clocks = (revision: number) => <>
    <Clock id="first-clock" intervalMs={5000} revision={revision} eventAt={START}/>
    <Clock id="second-clock" intervalMs={5000} revision={revision} eventAt={START}/>
  </>;
  const view = render(clocks(0));
  for (let revision = 1; revision <= 10; revision += 1) {
    act(() => { vi.advanceTimersByTime(1000); });
    view.rerender(clocks(revision));
  }
  const expectedText = new Intl.RelativeTimeFormat("en", { numeric: "auto", style: "short" }).format(-10, "second");
  for (const id of ["first-clock", "second-clock"]) {
    expect.soft(Number(screen.getByTestId(id).getAttribute("data-now"))).toBe(START + 10_000);
    expect.soft(screen.getByTestId(id).textContent).toBe(expectedText);
  }
});

it("refreshes a dormant clock immediately on remount so a past event cannot appear to be in the future", () => {
  const view = render(<Clock id="relative-clock" intervalMs={10_000} revision={0} eventAt={START - 1000}/>);
  view.unmount();
  act(() => { vi.advanceTimersByTime(120_000); });
  const eventAt = Date.now() - 1000;
  expect(eventAt).toBeLessThan(Date.now());
  render(<Clock id="relative-clock" intervalMs={10_000} revision={1} eventAt={eventAt}/>);
  expect.soft(Number(screen.getByTestId("relative-clock").getAttribute("data-now"))).toBe(Date.now());
  expect.soft(screen.getByTestId("relative-clock").textContent).toBe(
    new Intl.RelativeTimeFormat("en", { numeric: "auto", style: "short" }).format(-1, "second"),
  );
});

it.each(["en", "zh-CN"] as const)("reports an actual future event truthfully in %s while retaining past and immediate semantics", locale => {
  activateLocale(locale);
  const now = Date.now(), format = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
  expect.soft(formatRelative(now + 30_000, now)).toBe(format.format(30, "second"));
  expect.soft(formatRelative(now - 30_000, now)).toBe(format.format(-30, "second"));
  expect.soft(formatRelative(now, now)).toBe(format.format(-1, "second"));
});
