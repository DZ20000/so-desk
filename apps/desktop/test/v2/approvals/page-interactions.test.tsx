// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { DesktopAuditReceipt, DesktopPendingApproval } from "../../../src/shared.js";
import { createComponentApi, clearFeatureQueries, renderFeature } from "../settings/component-harness.js";
import { PendingApprovals } from "../../../src/renderer/features/approvals/pending.js";
import { AuditReceipts } from "../../../src/renderer/features/approvals/audit.js";

afterEach(() => { cleanup(); clearFeatureQueries(); });
const request: DesktopPendingApproval = { id: "pending-test-request", phase: "queued", toolName: "files.replace",
  title: "File change", message: "Review", detail: "One change", requestedAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 300_000).toISOString(), burstDetected: false,
  context: { requesterId: "agent-test", workspaceId: "workspace-test", permissionLevel: "consequential", destructive: false,
    sideEffect: "writes file", target: { kind: "path", value: "src/main.ts" } } };
const receipt: DesktopAuditReceipt = { id: "audit-exact-id", occurredAt: "2026-01-01T12:00:00Z", principalId: "agent-test",
  toolName: "files.read", operation: "read", outcome: "succeeded", workspaceId: "workspace-test", relativePath: "src/main.ts",
  beforeSha256: null, afterSha256: null, errorCode: null };
describe("Approvals and audit actual controls", () => {
  it.each(["queued", "unavailable"] as const)("opens the exact request and reports %s without claiming it is open", async result => {
    const f = createComponentApi({ approvals: [request] }); f.api.openApproval.mockResolvedValue(result);
    renderFeature(<PendingApprovals active />);
    const entry = await screen.findByTestId("approval-entry");
    expect(entry.getAttribute("data-request-id")).toBe(request.id);
    fireEvent.click(entry);
    await waitFor(() => expect(f.api.openApproval).toHaveBeenCalledExactlyOnceWith(request.id));
    await waitFor(() => expect(screen.getByTestId("approvals-open-feedback").getAttribute("data-result")).toBe(result));
    expect(screen.queryByText("The trusted approval window is open.")).toBeNull();
  });
  it("opens the clicked audit receipt with its exact identity and only reads the bounded receipt API", async () => {
    const f = createComponentApi({ receipts: [receipt] });
    renderFeature(<AuditReceipts active />);
    fireEvent.click(await screen.findByTestId("audit-entry"));
    const detail = await screen.findByTestId("audit-detail");
    expect(detail.getAttribute("data-receipt-id")).toBe(receipt.id);
    expect(detail.textContent).toContain("agent-test");
    expect(f.api.getAuditReceipts).toHaveBeenCalledWith(100);
    expect(f.api.openApproval).not.toHaveBeenCalled();
    expect(f.api.setPermissionProfile).not.toHaveBeenCalled();
  });
});
