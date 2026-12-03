import { describe, expect, it } from "vitest";
import type { DesktopAuditReceipt, DesktopPendingApproval } from "../../../src/shared.js";
import { approvalRisk, filterReceipts, remainingParts, remainingSeconds } from "../../../src/renderer/features/approvals/model.js";

const receipt: DesktopAuditReceipt = { id: "receipt-a", principalId: "agent-a", occurredAt: "2026-01-01T12:00:00Z",
  toolName: "files.replace", operation: "replace", outcome: "succeeded", workspaceId: "workspace-a", relativePath: "src/main.ts",
  beforeSha256: "a".repeat(64), afterSha256: "b".repeat(64), errorCode: null };
describe("audit loaded-record filtering", () => {
  it("uses exact loaded records and combines outcome with requester/path search", () => {
    const failed = { ...receipt, id: "receipt-b", outcome: "failed", principalId: "agent-b", relativePath: "notes.md" };
    expect(filterReceipts([receipt, failed], " AGENT-A ", "succeeded")).toEqual([receipt]);
    expect(filterReceipts([receipt, failed], "src/main", "failed")).toEqual([]);
    expect(filterReceipts([receipt, failed], "workspace-a", "all")).toEqual([receipt, failed]);
    expect(receipt.relativePath).toBe("src/main.ts");
  });
  it("can find exact receipts and hashes without adding backend paging", () => {
    expect(filterReceipts([receipt], "receipt-a", "all")).toEqual([receipt]);
    expect(filterReceipts([receipt], "b".repeat(64), "all")).toEqual([receipt]);
  });
});
describe("approval expiry and risk truth", () => {
  it("uses the original deadline and never combines the level with a malformed countdown", () => {
    const now = Date.parse("2026-01-01T12:00:00Z");
    expect(remainingSeconds("2026-01-01T12:01:00Z", now)).toBe(60);
    expect(remainingParts(60)).toEqual({ kind: "clock", value: "1:00" });
    expect(remainingParts(3900)).toEqual({ kind: "hours", hours: 1, minutes: 5 });
    expect(remainingParts(86401)).toEqual({ kind: "overDay" });
    expect(remainingSeconds("2026-01-01T11:59:00Z", now)).toBe(0);
    expect(remainingSeconds("bad-date", now)).toBeNull();
  });
  it("only marks administrator handoff when the trusted flag is explicit", () => {
    const request = { context: { destructive: true, permissionLevel: "consequential", target: { value: "requires administrator", kind: "tool" } } } as DesktopPendingApproval;
    expect(approvalRisk(request)).toBe("destructive");
    expect(approvalRisk({ ...request, context: { ...request.context!, administratorRequired: true } })).toBe("handoff");
    expect(approvalRisk({ ...request, context: { ...request.context!, destructive: false } })).toBe("normal");
  });
});
