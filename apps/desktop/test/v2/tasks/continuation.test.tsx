// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaskContinuationBindInput, TaskContinuationStatus, TaskContinuationTarget } from "@sovereign/control-plane-contract";
import { TaskContinuationControl, TaskContinuationFeedback } from "../../../src/renderer/features/tasks/TaskContinuation.js";
import { useTaskContinuation } from "../../../src/renderer/features/tasks/continuation-state.js";
import { clearFeatureQueries, renderFeature } from "../settings/component-harness.js";
import { setupOverview, task } from "../overview/fixtures.js";
import { message } from "../tasks-domain/fixtures.js";

const taskId = "continuation-ui-task";
const chat: TaskContinuationTarget = { kind: "chatgpt", threadId: "original-chat", hostId: null };
const codex: TaskContinuationTarget = { kind: "codex", threadId: "local-thread", hostId: "original-host" };
const at = "2026-11-25T10:00:00.000Z";
const user = message(taskId, 2, "Continue this work");
function status(patch: Partial<TaskContinuationStatus> = {}): TaskContinuationStatus {
  return { schemaVersion: "scr.task-continuation/v1", taskId, generation: 0, binding: null,
    availability: "unbound", aiwebFallbackConfigured: false, dispatches: [], ...patch };
}
function binding(target = chat) {
  return { generation: 1, target, principalId: "owned-principal", agentId: "owned-agent",
    workspaceRoot: "C:/owned/project", allowAiwebFallback: false, boundAt: at };
}
function fixture(initial = status()) {
  const runtime = setupOverview([task(taskId, { status: "succeeded" })]);
  let saved = initial;
  const api = Object.assign(runtime.api, {
    getTaskContinuation: vi.fn(async () => saved),
    listTaskContinuationTargets: vi.fn(async (input: { kind: "chatgpt" | "codex" }) => ({
      native: "ready" as const, nextCursor: null,
      targets: [{ target: input.kind === "chatgpt" ? chat : codex,
        title: input.kind === "chatgpt" ? "Original Chat" : "Coding Thread", activity: "idle" as const }],
    })),
    bindTaskContinuation: vi.fn(async (input: TaskContinuationBindInput) => {
      saved = status({ generation: input.expectedGeneration + 1, availability: "ready",
        aiwebFallbackConfigured: initial.aiwebFallbackConfigured,
        binding: { ...binding(input.target), generation: input.expectedGeneration + 1, allowAiwebFallback: input.allowAiwebFallback === true } });
      return saved;
    }),
    unbindTaskContinuation: vi.fn(async () => saved = status({ generation: saved.generation + 1 })),
    retryTaskContinuation: vi.fn(async () => saved),
  });
  return { api };
}
function Controls({ formal = true }: { readonly formal?: boolean }) {
  const view = useTaskContinuation(taskId, { active: true, formal, revision: "stable" });
  return <><TaskContinuationControl view={view} /><TaskContinuationFeedback view={view} message={user} needsContinuation /></>;
}
async function choose() {
  const button = await screen.findByTestId("continuation-choose");
  await waitFor(() => expect(button.getAttribute("aria-busy")).not.toBe("true"));
  fireEvent.click(button);
  await screen.findByRole("radio", { name: "Original Chat" });
}
afterEach(() => { cleanup(); clearFeatureQueries(); });

describe("Explicit original-conversation binding", () => {
  it("does not offer binding controls or query native targets for inferred activity", () => {
    const { api } = fixture();
    renderFeature(<Controls formal={false} />);
    expect(screen.queryByTestId("continuation-choose")).toBeNull();
    expect(screen.queryByTestId("continuation-feedback")).toBeNull();
    expect(api.getTaskContinuation).not.toHaveBeenCalled();
    expect(api.listTaskContinuationTargets).not.toHaveBeenCalled();
    expect(api.bindTaskContinuation).not.toHaveBeenCalled();
  });

  it("reads without auto-binding or sending, then binds only the selected exact target", async () => {
    const { api } = fixture();
    renderFeature(<Controls />);
    await screen.findByText("Saved · no original conversation is bound");
    expect(api.listTaskContinuationTargets).not.toHaveBeenCalled();
    expect(api.bindTaskContinuation).not.toHaveBeenCalled();
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
    await choose();
    expect(api.bindTaskContinuation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "Original Chat" }));
    fireEvent.click(screen.getByTestId("continuation-bind"));
    await waitFor(() => expect(api.bindTaskContinuation).toHaveBeenCalledExactlyOnceWith({
      taskId, expectedGeneration: 0, target: chat, allowAiwebFallback: false,
    }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
    expect(api.retryTaskContinuation).not.toHaveBeenCalled();
  });

  it("requires an explicit fallback choice and never offers web fallback for a local Codex thread", async () => {
    const { api } = fixture(status({ aiwebFallbackConfigured: true }));
    renderFeature(<Controls />);
    await choose();
    fireEvent.click(screen.getByRole("radio", { name: "Original Chat" }));
    const fallback = screen.getByTestId("continuation-fallback") as HTMLInputElement;
    expect(fallback.checked).toBe(false);
    fireEvent.click(fallback);
    fireEvent.click(screen.getByTestId("continuation-bind"));
    await waitFor(() => expect(api.bindTaskContinuation).toHaveBeenCalledWith(expect.objectContaining({ allowAiwebFallback: true })));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await choose();
    fireEvent.click(screen.getByRole("radio", { name: "Coding Thread" }));
    expect(screen.queryByTestId("continuation-fallback")).toBeNull();
    expect(screen.getByText("This Codex thread stays on its original host. It will not create a web conversation.")).toBeTruthy();
  });

  it.each([true, false])("requires explicit opt-in and real AIWeb configuration for a fallback-only target (%s)", async configured => {
    const { api } = fixture(status({ aiwebFallbackConfigured: configured }));
    api.listTaskContinuationTargets.mockImplementation(async input => ({
      native: "ready", nextCursor: null,
      targets: [{ target: input.kind === "chatgpt" ? chat : codex,
        title: input.kind === "chatgpt" ? "Original Chat" : "Coding Thread", activity: "idle",
        ...(input.kind === "chatgpt" ? { nativeRouteSupported: false } : {}) }],
    }));
    renderFeature(<Controls />);
    await choose();
    fireEvent.click(screen.getByRole("radio", { name: "Original Chat" }));
    const bind = screen.getByTestId("continuation-bind") as HTMLButtonElement;
    expect(bind.disabled).toBe(true);
    expect(screen.getByText("When desktop is closed")).toBeTruthy();
    expect(screen.getByText(/This native connection cannot continue this conversation directly/)).toBeTruthy();
    fireEvent.click(bind);
    expect(api.bindTaskContinuation).not.toHaveBeenCalled();
    const fallback = screen.getByTestId("continuation-fallback") as HTMLInputElement;
    expect(fallback.checked).toBe(false);
    expect(fallback.disabled).toBe(!configured);
    if (configured) {
      fireEvent.click(fallback);
      expect(bind.disabled).toBe(false);
      fireEvent.click(bind);
      await waitFor(() => expect(api.bindTaskContinuation).toHaveBeenCalledExactlyOnceWith({
        taskId, expectedGeneration: 0, target: chat, allowAiwebFallback: true,
      }));
    }
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
  });

  it("does not repeat a binding write when its response is lost", async () => {
    const { api } = fixture();
    api.bindTaskContinuation.mockRejectedValueOnce(new Error("Lost response after possible commit"));
    renderFeature(<Controls />);
    await choose();
    fireEvent.click(screen.getByRole("radio", { name: "Original Chat" }));
    fireEvent.click(screen.getByTestId("continuation-bind"));
    await screen.findByText("The change could not be confirmed. Refresh its state before trying again.");
    expect(api.bindTaskContinuation).toHaveBeenCalledOnce();
    expect(api.getTaskContinuation.mock.calls.length).toBeGreaterThan(1);
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
  });

  it.each(["accepted", "unknown"] as const)("keeps %s distinct from Agent acknowledgement and forbids blind retry", async state => {
    const { api } = fixture(status({ generation: 1, binding: binding(), availability: "ready",
      dispatches: [{ userMessageId: user.id, sequence: user.sequence, bindingGeneration: 1, status: state,
        attemptId: "attempt", attemptCount: 1, automaticChecks: 0, nextCheckAt: null, reason: null,
        transport: state === "accepted" ? "native" : null,
        receipt: state === "accepted" ? { attemptId: "attempt", target: chat, acceptedAt: at, evidence: "native-verified-target-tool-success" } : null,
        createdAt: at, updatedAt: at }] }));
    renderFeature(<Controls />);
    const feedback = await screen.findByTestId("continuation-feedback");
    expect(feedback.textContent).toBe(state === "accepted"
      ? "Submitted to the original conversation · waiting for Agent acknowledgement"
      : "Delivery result unknown · no automatic resend");
    expect(screen.queryByTestId("continuation-retry")).toBeNull();
    expect(user.acknowledgedAt).toBeNull();
    expect(api.retryTaskContinuation).not.toHaveBeenCalled();
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
  });

  it("offers a deliberate retry only for a confirmed unsent message after bounded automatic checks end", async () => {
    const { api } = fixture(status({ generation: 1, binding: binding(), availability: "ready",
      dispatches: [{ userMessageId: user.id, sequence: 2, bindingGeneration: 1, status: "definitelyNotSent",
        attemptId: "attempt", attemptCount: 1, automaticChecks: 6, nextCheckAt: null, reason: "busy",
        transport: null, receipt: null, createdAt: at, updatedAt: at }] }));
    renderFeature(<Controls />);
    fireEvent.click(await screen.findByTestId("continuation-retry"));
    await waitFor(() => expect(api.retryTaskContinuation).toHaveBeenCalledExactlyOnceWith({ taskId, userMessageId: user.id, expectedGeneration: 1 }));
    expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
  });
});
