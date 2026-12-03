import { describe, expect, it } from "vitest";
import type { TaskContinuationStatus } from "@sovereign/control-plane-contract";
import { validateContinuationStatus, validateContinuationTargets } from "../../../src/renderer/features/tasks/continuation-integrity.js";

const at = "2026-11-25T10:00:00.000Z";
function status(): TaskContinuationStatus {
  return {
    schemaVersion: "scr.task-continuation/v1", taskId: "task", generation: 2, availability: "ready", aiwebFallbackConfigured: false,
    binding: { generation: 2, target: { kind: "codex", threadId: "original", hostId: "local" },
      principalId: "principal", agentId: "agent", workspaceRoot: "C:/project", allowAiwebFallback: false, boundAt: at },
    dispatches: [{ userMessageId: "message", sequence: 2, bindingGeneration: 2, status: "accepted",
      attemptId: "attempt", attemptCount: 1, automaticChecks: 0, nextCheckAt: null, reason: null, transport: "native",
      receipt: { attemptId: "attempt", target: { kind: "codex", threadId: "original", hostId: "local" },
        acceptedAt: at, evidence: "native-verified-target-tool-success" }, createdAt: at, updatedAt: at }],
  };
}
describe("Native continuation response integrity", () => {
  it("retains accepted old-generation targets after rebind or unbind without claiming current delivery", () => {
    const value = status();
    Object.assign(value.dispatches[0]!, { bindingGeneration: 1 });
    Object.assign(value.dispatches[0]!.receipt!.target, { threadId: "earlier" });
    expect(validateContinuationStatus("task", value)).toBe(value);
    Object.assign(value, { binding: null, availability: "unbound" });
    expect(validateContinuationStatus("task", value)).toBe(value);
  });
  it("preserves legitimate owner text and an uncertain result without an invented transport receipt", () => {
    const value = status();
    Object.assign(value.binding!, { agentId: "owner\ncontinued", principalId: "principal\tname" });
    Object.assign(value.dispatches[0]!, { status: "unknown", transport: null, receipt: null });
    expect(validateContinuationStatus("task", value)).toBe(value);
    Object.assign(value.dispatches[0]!, { status: "queued", nextCheckAt: at });
    expect(validateContinuationStatus("task", value)).toBe(value);
  });
  const corruptions: readonly [string, (value: TaskContinuationStatus) => void][] = [
    ["foreign Task", value => { Object.assign(value, { taskId: "foreign" }); }],
    ["missing binding", value => { Object.assign(value, { binding: undefined }); }],
    ["generation mismatch", value => { Object.assign(value.binding!, { generation: 1 }); }],
    ["ambiguous Codex host", value => { Object.assign(value.binding!.target, { hostId: null }); }],
    ["duplicate dispatch", value => { Object.assign(value, { dispatches: [value.dispatches[0], structuredClone(value.dispatches[0])] }); }],
    ["invalid message sequence", value => { Object.assign(value.dispatches[0]!, { sequence: 0 }); }],
    ["future generation", value => { Object.assign(value.dispatches[0]!, { bindingGeneration: 3 }); }],
    ["missing accepted receipt", value => { Object.assign(value.dispatches[0]!, { receipt: null }); }],
    ["wrong receipt attempt", value => { Object.assign(value.dispatches[0]!.receipt!, { attemptId: "other" }); }],
    ["wrong receipt target", value => { Object.assign(value.dispatches[0]!.receipt!.target, { threadId: "other" }); }],
    ["wrong receipt evidence", value => { Object.assign(value.dispatches[0]!.receipt!, { evidence: "aiweb-verified-job-manifest" }); }],
    ["uncertain delivery scheduled for replay", value => { Object.assign(value.dispatches[0]!, { status: "unknown", receipt: null, nextCheckAt: at }); }],
    ["invalid timestamp", value => { Object.assign(value.dispatches[0]!, { updatedAt: "not a time" }); }],
    ["oversized history", value => { Object.assign(value, { dispatches: Array.from({ length: 21 }, (_, index) =>
      ({ ...value.dispatches[0]!, userMessageId: "message-" + index })) }); }],
  ];
  it.each(corruptions)("rejects %s instead of asserting accepted delivery or allowing replay", (_name, corrupt) => {
    const value = status(); corrupt(value);
    expect(() => validateContinuationStatus("task", value)).toThrow();
  });
  it("accepts one message in different generations but rejects cross-kind and duplicate target pages", () => {
    const value = status(), earlier = structuredClone(value.dispatches[0]!);
    Object.assign(earlier, { bindingGeneration: 1 });
    Object.assign(value, { dispatches: [value.dispatches[0], earlier] });
    expect(() => validateContinuationStatus("task", value)).not.toThrow();
    const entry = { target: value.binding!.target, title: "Original", activity: "idle" as const };
    const page = { native: "ready" as const, targets: [entry], nextCursor: null };
    expect(validateContinuationTargets("codex", page)).toBe(page);
    expect(() => validateContinuationTargets("chatgpt", page)).toThrow();
    expect(() => validateContinuationTargets("codex", { ...page, targets: [entry, entry] })).toThrow();
  });
});
