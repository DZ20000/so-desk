// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearFeatureQueries, renderFeature } from "../settings/component-harness.js";
import { OverviewApprovals } from "../../../src/renderer/features/overview/approval-summary.js";
import { intents, readRoute } from "../../../src/renderer/state/router.js";
import { approval, setupOverview } from "./fixtures.js";

afterEach(() => { cleanup(); clearFeatureQueries(); vi.useRealTimers(); });
describe("Overview approval controls", () => {
  it("always opens Pending from the summary even when Audit was last selected", async () => {
    const f = setupOverview([], [approval()]);
    intents.openApprovals("audit");
    renderFeature(<OverviewApprovals active/>);
    fireEvent.click(await screen.findByTestId("overview-pending-approvals"));
    expect(readRoute()).toEqual({ id: "approvals", tab: "approvals" });
    expect(f.api.openApproval).not.toHaveBeenCalled();
    expect(f.api.invokeTool).not.toHaveBeenCalled();
  });
  it.each(["opened", "queued", "unavailable"] as const)("opens only the exact approval after clicking and reports %s honestly", async result => {
    const request = approval("request-" + result); const f = setupOverview([], [request]);
    f.api.openApproval.mockResolvedValue(result);
    renderFeature(<OverviewApprovals active/>);
    const entry = await screen.findByTestId("approval-entry");
    expect(entry.getAttribute("data-request-id")).toBe(request.id);
    expect(f.api.openApproval).not.toHaveBeenCalled();
    fireEvent.click(entry);
    await waitFor(() => expect(f.api.openApproval).toHaveBeenCalledExactlyOnceWith(request.id));
    await waitFor(() => expect(screen.getByTestId("overview-approval-feedback").dataset.result).toBe(result));
    expect(f.api.sendTaskUserMessage).not.toHaveBeenCalled();
    expect(f.api.selectProjectWorkspace).not.toHaveBeenCalled();
  });
  it("handles Enter on the actual RAC approval row", async () => {
    const request = approval("keyboard-approval"); const f = setupOverview([], [request]);
    f.api.openApproval.mockResolvedValue("opened");
    renderFeature(<OverviewApprovals active/>);
    const entry = await screen.findByTestId("approval-entry"); entry.focus();
    fireEvent.keyDown(entry, { key: "Enter", code: "Enter", charCode: 13, keyCode: 13 });
    fireEvent.keyUp(entry, { key: "Enter", code: "Enter", charCode: 13, keyCode: 13 });
    await waitFor(() => expect(f.api.openApproval).toHaveBeenCalledExactlyOnceWith(request.id));
  });
  it("shows read failure instead of claiming there are zero approvals", async () => {
    const f = setupOverview([]); f.api.getApprovals.mockRejectedValue(new Error("Read failed"));
    renderFeature(<OverviewApprovals active/>);
    await screen.findByText("Approvals unavailable");
    expect(screen.queryByTestId("overview-pending-approvals")).toBeNull();
    expect(f.api.openApproval).not.toHaveBeenCalled();
  });
  it("does not apply an old open-result to a new runtime generation", async () => {
    const f = setupOverview([], [approval()]);
    let complete!: (value: "opened") => void;
    f.api.openApproval.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    renderFeature(<OverviewApprovals active/>);
    fireEvent.click(await screen.findByTestId("approval-entry"));
    await waitFor(() => expect(f.api.openApproval).toHaveBeenCalledOnce());
    f.change({ credentialGeneration: 2 });
    await act(async () => { complete("opened"); });
    expect(screen.queryByTestId("overview-approval-feedback")).toBeNull();
  });
});
