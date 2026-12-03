// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { act, cleanup, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopTaskDetail } from "../../../src/shared.js";
import { StepPreview } from "../../../src/renderer/features/tasks/StepPreview.js";
import { useTaskPlanPreview, taskPlanPreviewQueryKey } from "../../../src/renderer/features/tasks/step-preview-query.js";
import { taskDetailQueryKey } from "../../../src/renderer/features/tasks/queries.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { readRuntimeEpoch } from "../../../src/renderer/state/runtime-state.js";
import { activateLocale } from "../../../src/renderer/i18n/index.js";
import { renderFeature } from "../settings/component-harness.js";
import { detail, message, deferred, setupTaskApi, QueryWrapper, writeCalls } from "../tasks-data/harness.js";

const steps = [
  { id: "read", title: "Read source", status: "succeeded" as const, updatedAt: "2026-11-24T12:00:00.000Z" },
  { id: "build", title: "Build source", status: "running" as const, updatedAt: "2026-11-24T12:00:00.000Z" },
  { id: "verify", title: "Verify source", status: "pending" as const, updatedAt: "2026-11-24T12:00:00.000Z" },
];
function previewDetail(id: string, plan = steps): DesktopTaskDetail {
  const base = detail(id, [message(id, 301, "Latest", { role: "assistant" })]);
  return { ...base, task: { ...base.task, progress: { current: 1, total: 4, label: null }, steps: plan } };
}
beforeEach(() => { activateLocale("en"); });
afterEach(() => { cleanup(); queryClient.clear(); });
describe("real step-preview interaction", () => {
  it("reads one message only on hover and preserves the full conversation cache", async () => {
    const f = setupTaskApi(), pending = deferred<DesktopTaskDetail>();
    const full = detail("a", Array.from({ length: 300 }, (_, i) => message("a", i + 1, "Message " + i)));
    queryClient.setQueryData(taskDetailQueryKey("a"), full);
    f.api.getTaskDetail.mockImplementation(() => pending.promise);
    const open = vi.fn(); renderFeature(<StepPreview task={{ id: "a" }} onOpenPlan={open} />);
    expect(f.api.getTaskDetail).not.toHaveBeenCalled();
    const trigger = screen.getByTestId("task-step-preview-trigger");
    fireEvent.mouseEnter(trigger);
    await waitFor(() => expect(f.api.getTaskDetail).toHaveBeenCalledWith("a", 1));
    expect(await screen.findByText("Loading steps…")).toBeTruthy();
    await act(async () => { pending.resolve(previewDetail("a")); });
    expect(await screen.findByText("Build source")).toBeTruthy();
    expect(trigger.textContent).toContain("1/3");
    expect(trigger.textContent).not.toContain("1/4");
    expect(queryClient.getQueryData(taskDetailQueryKey("a"))).toEqual(full);
    expect(queryClient.getQueryData(taskPlanPreviewQueryKey("a"))).toMatchObject({ id: "a", steps });
    fireEvent.mouseLeave(trigger);
    fireEvent.mouseEnter(screen.getByTestId("task-step-preview"));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 180)); });
    expect(screen.getByTestId("task-step-preview")).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId("task-step-preview"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("task-step-preview")).toBeNull());
    expect(open).not.toHaveBeenCalled(); expect(writeCalls(f.api)).toBe(0);
  });
  it("opens on keyboard focus, dismisses with Escape, and clicks the real plan destination once", async () => {
    const f = setupTaskApi(); f.api.getTaskDetail.mockResolvedValue(previewDetail("focus"));
    const open = vi.fn(); renderFeature(<StepPreview task={{ id: "focus" }} onOpenPlan={open} triggerTestId="task-plan-open" />);
    const trigger = screen.getByTestId("task-plan-open");
    act(() => { trigger.focus(); });
    expect(await screen.findByText("Read source")).toBeTruthy();
    fireEvent.keyDown(trigger, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("task-step-preview")).toBeNull());
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    expect(open).toHaveBeenCalledOnce(); expect(writeCalls(f.api)).toBe(0);
  });
  it("reports failure, retries only on request, and distinguishes a loaded empty plan", async () => {
    const f = setupTaskApi(); f.api.getTaskDetail.mockRejectedValueOnce(new Error("read failed")).mockResolvedValueOnce(previewDetail("empty", []));
    renderFeature(<StepPreview task={{ id: "empty" }} onOpenPlan={() => {}} />);
    fireEvent.mouseEnter(screen.getByTestId("task-step-preview-trigger"));
    expect(await screen.findByText("Steps could not be loaded.")).toBeTruthy();
    expect(f.api.getTaskDetail).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No steps have been provided.")).toBeTruthy();
    expect(f.api.getTaskDetail.mock.calls).toEqual([["empty", 1], ["empty", 1]]);
    expect(screen.getByTestId("task-step-preview-trigger").textContent).not.toContain("0/0");
    expect(writeCalls(f.api)).toBe(0);
  });
  it("uses supplied inspector steps without another read", async () => {
    const f = setupTaskApi();
    renderFeature(<StepPreview task={{ id: "known", steps }} onOpenPlan={() => {}} />);
    fireEvent.mouseEnter(screen.getByTestId("task-step-preview-trigger"));
    expect(await screen.findByText("Verify source")).toBeTruthy();
    expect(f.api.getTaskDetail).not.toHaveBeenCalled();
  });
  it("cannot reuse an earlier runtime generation or a foreign task response", async () => {
    const f = setupTaskApi(), old = deferred<DesktopTaskDetail>();
    f.api.getTaskDetail.mockImplementationOnce(() => old.promise).mockResolvedValue(previewDetail("same"));
    const firstEpoch = readRuntimeEpoch();
    const hook = renderHook(() => useTaskPlanPreview({ id: "same" }, true), { wrapper: QueryWrapper });
    await waitFor(() => expect(f.api.getTaskDetail).toHaveBeenCalledOnce());
    f.changeState({ credentialGeneration: f.state().credentialGeneration + 1 });
    await act(async () => { old.resolve(previewDetail("foreign")); });
    await waitFor(() => expect(hook.result.current.plan.steps).toEqual(steps));
    expect(readRuntimeEpoch()).not.toBe(firstEpoch);
    expect(taskPlanPreviewQueryKey("same", firstEpoch)).not.toEqual(taskPlanPreviewQueryKey("same"));
    expect(queryClient.getQueryData(taskDetailQueryKey("same"))).toBeUndefined();
    expect(writeCalls(f.api)).toBe(0);
  });
  it("rejects a response larger than the one-message preview bound", async () => {
    const f = setupTaskApi();
    f.api.getTaskDetail.mockResolvedValue(detail("bound", [message("bound", 1, "One"), message("bound", 2, "Two")]));
    const hook = renderHook(() => useTaskPlanPreview({ id: "bound" }, true), { wrapper: QueryWrapper });
    await waitFor(() => expect(hook.result.current.failed).toBe(true));
    expect(hook.result.current.plan.loaded).toBe(false); expect(writeCalls(f.api)).toBe(0);
  });
});
