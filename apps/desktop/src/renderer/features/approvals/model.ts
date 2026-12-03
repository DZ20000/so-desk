import type { DesktopAuditReceipt, DesktopPendingApproval } from "../../../shared.js";

export type AuditOutcome = "all" | "succeeded" | "denied" | "failed";
export function filterReceipts(receipts: readonly DesktopAuditReceipt[], search: string, outcome: AuditOutcome): readonly DesktopAuditReceipt[] {
  const needle = search.trim().toLocaleLowerCase();
  return receipts.filter(receipt => (outcome === "all" || receipt.outcome === outcome) &&
    [receipt.id, receipt.principalId, receipt.toolName, receipt.operation, receipt.relativePath, receipt.workspaceId,
      receipt.beforeSha256, receipt.afterSha256, receipt.errorCode].filter(value => value !== null).join(" ").toLocaleLowerCase().includes(needle));
}
export function approvalRisk(request: DesktopPendingApproval): "normal" | "destructive" | "handoff" {
  return request.context?.administratorRequired === true ? "handoff" : request.context?.destructive === true ? "destructive" : "normal";
}
export function remainingSeconds(expiresAt: string, now: number): number | null {
  const expires = Date.parse(expiresAt);
  return Number.isFinite(expires) ? Math.max(0, Math.ceil((expires - now) / 1000)) : null;
}
export function remainingParts(seconds: number): { kind: "expired" | "overDay" } | { kind: "clock"; value: string } | { kind: "hours"; hours: number; minutes: number } {
  if (seconds <= 0) return { kind: "expired" };
  if (seconds >= 86400) return { kind: "overDay" };
  if (seconds >= 3600) return { kind: "hours", hours: Math.floor(seconds / 3600), minutes: Math.floor(seconds % 3600 / 60) };
  return { kind: "clock", value: Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0") };
}
