import { describe, expect, it } from "vitest";
import type { DesktopTaskContextSummary, DesktopTaskMessage } from "../src/shared.js";
import { conversationEntries, summaryOriginals } from "../src/renderer/features/tasks/context-summary-history.js";

const message = (sequence: number): DesktopTaskMessage => ({
  id: `m${sequence}`, taskId: "task", sequence, role: "assistant", agentId: "agent", agentName: "Agent",
  content: `Original ${sequence}`, createdAt: `2026-11-29T10:${String(sequence).padStart(2, "0")}:00Z`, acknowledgedAt: null,
});
const summary = (overrides: Partial<DesktopTaskContextSummary> = {}): DesktopTaskContextSummary => ({
  id: "s1", taskId: "task", fromSequence: 2, throughSequence: 4,
  startedAt: message(2).createdAt, endedAt: message(4).createdAt, activeDurationMs: 120000,
  content: "Completed stage", createdAt: message(6).createdAt, ...overrides,
});
const ids = (messages: readonly DesktopTaskMessage[], summaries: readonly DesktopTaskContextSummary[]) =>
  conversationEntries(messages, summaries).map(entry => entry.kind === "message" ? entry.message.id : entry.summary.id);

describe("context summary conversation history", () => {
  it("replaces only the recorded range and leaves later user messages visible", () => {
    expect(ids([message(1), message(2), message(4), { ...message(5), role: "user" }], [summary()])).toEqual(["m1", "s1", "m5"]);
  });
  it("keeps an older summary before the latest window and places older pages correctly", () => {
    expect(ids([message(5), message(6)], [summary()])).toEqual(["s1", "m5", "m6"]);
    expect(ids([message(1), message(2), message(5), message(6)], [summary()])).toEqual(["m1", "s1", "m5", "m6"]);
  });
  it("places a timestamp-only summary at stage end without folding messages", () => {
    expect(ids([message(1), message(2), message(5)], [summary({ fromSequence: null, throughSequence: null })])).toEqual(["m1", "m2", "s1", "m5"]);
  });
  it("retains native history without a completed summary, including empty summary content", () => {
    expect(ids([message(2), message(5)], [])).toEqual(["m2", "m5"]);
    expect(ids([message(2), message(5)], [summary({ content: " " })])).toEqual(["m2", "m5"]);
  });
  it("fills archived gaps, preserves loaded receipts, excludes other ranges and deduplicates", () => {
    const loaded = { ...message(3), acknowledgedAt: message(5).createdAt };
    const originals = summaryOriginals(summary(), [loaded, message(5)], [message(4), message(2), message(3)]);
    expect(originals.map(item => item.id)).toEqual(["m2", "m3", "m4"]);
    expect(originals[1]?.acknowledgedAt).toBe(loaded.acknowledgedAt);
  });
});

it("never folds another merged source that happens to use the same sequence range", () => {
  const other = { ...message(2), id: "other-2", taskId: "other" };
  expect(ids([message(2), other, message(5)], [summary()])).toEqual(["other-2", "s1", "m5"]);
  expect(summaryOriginals(summary(), [other, message(3)], [message(2)])).toEqual([message(2), message(3)]);
});
