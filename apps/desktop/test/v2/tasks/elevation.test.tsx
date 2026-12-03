// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { I18nProvider } from "@lingui/react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { DesktopTaskDetail, ElevationRequestView } from "@sovereign/control-plane-contract";
import { Conversation } from "../../../src/renderer/features/tasks/Conversation.js";
import { taskDetailQueryKey } from "../../../src/renderer/features/tasks/queries.js";
import { i18n } from "../../../src/renderer/i18n/index.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { QueryWrapper, deferred, detail, setupTaskApi } from "../tasks-data/harness.js";

const taskId = "elevation-ui-fixture";
function request(id: string, change: Partial<ElevationRequestView> = {}): ElevationRequestView {
  return { id, taskId, taskTitle: "Administrator fixture", reason: "Review one <script>literal</script> operation",
    planSha256: "a".repeat(64), phase: "running", requestedAt: "2026-11-30T18:00:00.000Z",
    expiresAt: "2026-11-30T19:00:00.000Z", grantExpiresAt: "2026-11-30T18:30:00.000Z",
    approvedMode: "task", taskAuthorizationActive: true, stepCount: 2, approvedStepCount: 2,
    completedStepCount: 1, currentStep: "service-query", error: null, results: [], ...change };
}
function Providers({ children }: { readonly children: ReactNode }) {
  return <I18nProvider i18n={i18n}><QueryWrapper>{children}</QueryWrapper></I18nProvider>;
}
afterEach(() => { cleanup(); queryClient.clear(); vi.restoreAllMocks(); });

it("preserves the main and later-step revoke controls, issues each explicit request once and never offers approval", async () => {
  const api = setupTaskApi();
  const active = request("active"), pending = request("pending", { phase: "pending", currentStep: null, taskAuthorizationActive: false, approvedStepCount: 0 });
  let current: DesktopTaskDetail = { ...detail(taskId), elevationRequests: [
    request("older", { phase: "expired", taskAuthorizationActive: false, currentStep: null }),
    pending, active, request("foreign", { taskId: "another-task", reason: "Foreign request must stay hidden" }),
  ] };
  api.api.getTaskDetail.mockImplementation(async () => current);
  const soft = deferred<ElevationRequestView>();
  const cancel = vi.fn().mockReturnValueOnce(soft.promise).mockImplementationOnce(async () => {
    const result = { ...active, phase: "cancelled" as const, taskAuthorizationActive: false, currentStep: null };
    current = { ...current, elevationRequests: [pending, result] }; return result;
  });
  Object.assign(api.api, { cancelElevation: cancel });
  render(<Conversation taskId={taskId} active mode="full" />, { wrapper: Providers });
  const panel = await screen.findByTestId("task-elevation");
  expect(panel.querySelectorAll("[data-request-id]")).toHaveLength(2);
  expect(panel.querySelector('[data-request-id="older"]')).toBeNull();
  expect(screen.queryByText("Foreign request must stay hidden")).toBeNull();
  expect(panel.querySelector("script")).toBeNull();
  expect(within(panel).queryByRole("button", { name: /approve/i })).toBeNull();
  expect(cancel).not.toHaveBeenCalled();
  const row = panel.querySelector<HTMLElement>('[data-request-id="active"]')!;
  const softButton = within(row).getByRole("button", { name: "Revoke task administrator authorization" });
  fireEvent.click(softButton); fireEvent.click(softButton);
  expect(cancel).toHaveBeenCalledExactlyOnceWith("active", false, taskId);
  expect(within(row).getByRole("button", { name: "Stop current execution" })).toHaveProperty("disabled", true);
  const revoking = { ...active, phase: "revoking" as const, taskAuthorizationActive: false };
  current = { ...current, elevationRequests: [pending, revoking] };
  await act(async () => { soft.resolve(revoking); await soft.promise; });
  await within(row).findByText("Later steps revoked");
  fireEvent.click(within(row).getByRole("button", { name: "Stop current execution" }));
  await within(row).findByText("Cancelled");
  expect(cancel.mock.calls).toEqual([["active", false, taskId], ["active", true, taskId]]);
  expect(within(row).queryByRole("button")).toBeNull();
  expect(within(row).getByText("Ending authorization does not automatically undo system changes already made.")).toBeTruthy();
  expect(api.api.invokeTool).not.toHaveBeenCalled();
  expect(api.api.sendTaskUserMessage).not.toHaveBeenCalled();
});

it.each(["connection-lost", "wrong-task"] as const)("does not report a stop or change task evidence after %s", async kind => {
  const api = setupTaskApi(), active = request("uncertain");
  const current: DesktopTaskDetail = { ...detail(taskId), elevationRequests: [active] };
  api.api.getTaskDetail.mockResolvedValue(current);
  const cancel = kind === "connection-lost" ? vi.fn().mockRejectedValue(new Error("Disconnected"))
    : vi.fn().mockResolvedValue({ ...active, taskId: "unrelated", phase: "cancelled", taskAuthorizationActive: false });
  Object.assign(api.api, { cancelElevation: cancel });
  render(<Conversation taskId={taskId} active mode="full" />, { wrapper: Providers });
  const panel = await screen.findByTestId("task-elevation");
  fireEvent.click(within(panel).getByRole("button", { name: "Stop current execution" }));
  await waitFor(() => expect(within(panel).getByRole("status").textContent).toContain("Revocation is not confirmed"));
  expect(cancel).toHaveBeenCalledOnce();
  expect(within(panel).queryByText("Cancelled")).toBeNull();
  expect(queryClient.getQueryData<DesktopTaskDetail>(taskDetailQueryKey(taskId))?.elevationRequests).toEqual([active]);
  expect(api.api.invokeTool).not.toHaveBeenCalled();
});
