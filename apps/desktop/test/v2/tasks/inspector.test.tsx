// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { I18nProvider } from "@lingui/react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { DesktopProjectWorkspaces, DesktopRunRecord, DesktopRunSummary, DesktopTaskDetail } from "../../../src/shared.js";
import { AllRuns } from "../../../src/renderer/features/tasks/AllRuns.js";
import { Conversation } from "../../../src/renderer/features/tasks/Conversation.js";
import { CoordinationPanel } from "../../../src/renderer/features/tasks/InspectorCoordination.js";
import { taskDetailQueryKey } from "../../../src/renderer/features/tasks/queries.js";
import { DetailsPanel } from "../../../src/renderer/features/tasks/InspectorDetails.js";
import { collapseRun, initializeTaskViewState, showInspectorTab } from "../../../src/renderer/features/tasks/ui-state.js";
import { i18n } from "../../../src/renderer/i18n/index.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { intents, readRoute } from "../../../src/renderer/state/router.js";
import { fixture } from "../../../../../tests/integration/task-registry-fixture.js";
import { QueryWrapper, deferred, detail, page, setupTaskApi, writeCalls } from "../tasks-data/harness.js";

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= function scrollIntoView() {};
});
afterEach(() => { cleanup(); queryClient.clear(); window.localStorage.removeItem("sovereign.ui.task-inspector.v2"); initializeTaskViewState(); collapseRun("inspector-runs"); vi.restoreAllMocks(); });

function Providers({ children }: { readonly children: ReactNode }) {
  return <I18nProvider i18n={i18n}><QueryWrapper>{children}</QueryWrapper></I18nProvider>;
}

function run(id: string, taskId: string | null, state: DesktopRunSummary["state"] = "succeeded"): DesktopRunSummary {
  return { schemaVersion: "scr.run/v1", id, kind: "terminal", label: `Run ${id}`, workspaceId: "demo-workspace", state,
    createdAt: "2026-01-01T00:00:00.000Z", startedAt: "2026-01-01T00:00:01.000Z", completedAt: null, exitCode: state === "succeeded" ? 0 : null,
    signal: null, durationMs: 1200, outputTruncated: false, cancelRequested: false, metadata: taskId === null ? {} : { taskId },
    stdoutBytes: 5, stderrBytes: 0 };
}
function record(summary: DesktopRunSummary): DesktopRunRecord {
  const { stdoutBytes: _out, stderrBytes: _err, ...base } = summary;
  return { ...base, stdout: `output of ${summary.id}`, stderr: "" };
}

describe("coordination history in the inspector", () => {
  it("shows localized kinds and states with literal content, loads earlier and refreshes by reading only", async () => {
    const api = setupTaskApi();
    const value = await fixture();
    const sender = value.registry.createTask({ title: "Sender", status: "running", agentId: "sender-agent", agentName: "Sender Agent" },
      "principal", value.workspace, "agent", "sender-transport");
    const recipient = value.registry.createTask({ title: "Recipient", status: "running", agentId: "recipient-agent", agentName: "Recipient Agent" },
      "principal", value.workspace, "agent", "recipient-transport");
    const store = value.registry.coordinationStore();
    for (let index = 1; index <= 3; index += 1) store.send({
      sourceTaskId: sender.id, sourceSessionId: "sender-mailbox", sourceAgentId: "sender-agent", targetTaskId: recipient.id,
      kind: "request", content: `Coordination <b>${index}</b>`, requiresAcknowledgement: true, idempotencyKey: `c-${index}`,
    }, { principalId: "principal", workspaceRoot: value.workspace, sessionId: "sender-transport" });
    api.api.getTaskCoordinationInbox.mockImplementation(async (id: string, before?: number) =>
      value.registry.coordinationInbox(id, before, before === undefined ? 2 : 50));
    render(<CoordinationPanel taskId={recipient.id} active />, { wrapper: Providers });
    await waitFor(() => expect(screen.getAllByText(/Coordination <b>/)).toHaveLength(2));
    expect(screen.getAllByText("Request", { exact: false }).length).toBeGreaterThan(0);
    expect(document.querySelector("b")).toBeNull();
    fireEvent.click(screen.getByTestId("task-coordination-older"));
    await waitFor(() => expect(screen.getAllByText(/Coordination <b>/)).toHaveLength(3));
    const reads = api.api.getTaskCoordinationInbox.mock.calls.length;
    api.api.getTaskCoordinationInbox.mockRejectedValueOnce(new Error("unavailable"));
    fireEvent.click(screen.getByTestId("task-coordination-refresh"));
    await waitFor(() => expect(screen.getByRole("alert").textContent ?? "").toContain("could not be refreshed"));
    expect(api.api.getTaskCoordinationInbox.mock.calls.length).toBe(reads + 1);
    expect(screen.getAllByText(/Coordination <b>/)).toHaveLength(3);
    expect(writeCalls(api.api)).toBe(0);
  });
});

describe("Open terminal here", () => {
  const task = (projectId: string) => ({ ...detail("terminal-task").task, projectId, projectName: "Demo" });
  function workspaces(active: string | null, selected: string | null): DesktopProjectWorkspaces {
    return { projectId: "demo-project", selectedWorkspaceId: selected, activeWorkspaceId: active, workspaces: [] };
  }

  it("creates exactly one session in the active project directory on an explicit click and opens it", async () => {
    const api = setupTaskApi();
    act(() => intents.openTask("terminal-task"));
    const read = vi.fn(async () => workspaces("demo-workspace", "demo-workspace"));
    Object.assign(api.api, { readProjectWorkspaces: read });
    const created = deferred<unknown>();
    api.api.invokeTool.mockReturnValue(created.promise);
    render(<DetailsPanel task={task("demo-project")} />, { wrapper: Providers });
    expect(api.api.invokeTool).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("task-open-terminal"));
    fireEvent.click(screen.getByTestId("task-open-terminal"));
    await waitFor(() => expect(api.api.invokeTool).toHaveBeenCalledTimes(1));
    expect(api.api.invokeTool).toHaveBeenCalledWith("terminal.session.create", { cwd: "", columns: 120, rows: 32 });
    await act(async () => { created.resolve({ id: "terminal-session-1", workspaceId: "demo-workspace" }); await created.promise; });
    await waitFor(() => expect(readRoute()).toEqual({ id: "terminal", sessionId: "terminal-session-1" }));
    expect(api.api.selectProjectWorkspace).not.toHaveBeenCalled();
    expect(api.api.chooseProjectWorkspace).not.toHaveBeenCalled();
  });

  it("explains an inactive project directory instead of opening a terminal elsewhere", async () => {
    const api = setupTaskApi();
    act(() => intents.openTask("terminal-task"));
    Object.assign(api.api, { readProjectWorkspaces: vi.fn(async () => workspaces("other-workspace", "demo-workspace")) });
    render(<DetailsPanel task={task("demo-project")} />, { wrapper: Providers });
    fireEvent.click(screen.getByTestId("task-open-terminal"));
    const feedback = await screen.findByTestId("task-open-terminal-feedback");
    expect(feedback.textContent).toContain("isn't active");
    expect(within(feedback).getByRole("button", { name: "Working directory…" })).toBeTruthy();
    expect(api.api.invokeTool).not.toHaveBeenCalled();
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: "terminal-task" });
    expect(writeCalls(api.api)).toBe(0);
  });

  it("does not open a session whose result returns after the open task changed", async () => {
    const api = setupTaskApi();
    act(() => intents.openTask("terminal-task"));
    Object.assign(api.api, { readProjectWorkspaces: vi.fn(async () => workspaces("demo-workspace", "demo-workspace")) });
    const created = deferred<unknown>();
    api.api.invokeTool.mockReturnValue(created.promise);
    render(<DetailsPanel task={task("demo-project")} />, { wrapper: Providers });
    fireEvent.click(screen.getByTestId("task-open-terminal"));
    await waitFor(() => expect(api.api.invokeTool).toHaveBeenCalledTimes(1));
    act(() => intents.openTask("another-task"));
    await act(async () => { created.resolve({ id: "late-session", workspaceId: "demo-workspace" }); await created.promise; });
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: "another-task" });
  });
});

describe("run output in the conversation", () => {
  it("expands the selected run over the stream, keeps the composer and draft, and never re-runs or cancels", async () => {
    const api = setupTaskApi();
    const taskId = "inspector-runs";
    const summary = run("run-a", taskId);
    const getRuns = vi.fn(async () => [summary, run("run-other", "someone-else")]);
    const getRun = vi.fn(async () => record(summary));
    const cancelRun = vi.fn();
    Object.assign(api.api, { getRuns, getRun, cancelRun });
    api.api.getTaskDetail.mockResolvedValue(detail(taskId, []) as DesktopTaskDetail);
    act(() => { intents.openTask(taskId); showInspectorTab(taskId, "runs"); });
    render(<Conversation taskId={taskId} active mode="full" />, { wrapper: Providers });
    const row = await waitFor(() => { const element = document.querySelector<HTMLElement>('[data-run-id="run-a"]'); expect(element).not.toBeNull(); return element!; });
    expect(document.querySelector('[data-run-id="run-other"]')).toBeNull();
    fireEvent.change(screen.getByTestId("message-input"), { target: { value: "Draft beside output" } });
    fireEvent.click(row);
    fireEvent.click(await screen.findByTestId("task-run-expand"));
    const expanded = await screen.findByTestId("task-run-expanded");
    expect(expanded.dataset.runId).toBe("run-a");
    await waitFor(() => expect(within(expanded).getByText("output of run-a")).toBeTruthy());
    expect(expanded.closest('[data-testid="message-composer"]')).toBeNull();
    expect((screen.getByTestId("message-input") as HTMLTextAreaElement).value).toBe("Draft beside output");
    fireEvent.click(screen.getByTestId("task-run-collapse"));
    await waitFor(() => expect(screen.queryByTestId("task-run-expanded")).toBeNull());
    expect(screen.getByTestId("message-list")).toBeTruthy();
    expect((screen.getByTestId("message-input") as HTMLTextAreaElement).value).toBe("Draft beside output");
    expect(cancelRun).not.toHaveBeenCalled();
    expect(api.api.invokeTool).not.toHaveBeenCalled();
    expect(api.api.sendTaskUserMessage).not.toHaveBeenCalled();
  });
});

describe("all runs association", () => {
  it("labels each run from its own task ID only: project, unknown task or unassociated", async () => {
    const api = setupTaskApi();
    const workspace = page(["known-task"]);
    api.api.getTaskWorkspace.mockResolvedValue(workspace);
    Object.assign(api.api, {
      getRuns: vi.fn(async () => [run("with-project", "known-task"), run("with-unknown", "missing-task"), run("without-task", null)]),
      getRun: vi.fn(),
    });
    render(<AllRuns active />, { wrapper: Providers });
    const projectName = workspace.projects[0]!.name;
    await waitFor(() => expect(document.querySelector('[data-run-id="with-project"]')?.textContent).toContain(projectName));
    expect(document.querySelector('[data-run-id="with-unknown"]')?.textContent).toContain("Task missing-task");
    expect(document.querySelector('[data-run-id="without-task"]')?.textContent).toContain("Unassociated run");
    expect(writeCalls(api.api)).toBe(0);
  });
});

describe("contributors in the existing task inspector", () => {
  it("shows recorded identities and assignments, preserves owner progress and keeps original authors after revocation", async () => {
    const api = setupTaskApi(), f = await fixture(), owner = { principalId: "roster-owner", sessionId: "owner-session" };
    const task = f.registry.createTask({ title: "Shared task fixture", status: "planning", agentId: "owner",
      agentName: "Owner Agent", currentStep: "Owner's total plan" }, owner.principalId, f.workspace, "agent", owner.sessionId);
    const store = f.registry.participantStore(), member = { principalId: "roster-member", sessionId: "member-session" };
    const requested = store.request({ taskId: task.id, agentId: "renderer", agentName: "Renderer Agent",
      assignment: "Check <b>literal</b> UI text" }, member);
    const approved = store.manage({ taskId: task.id, agentId: "owner", expectedOwnerEpoch: 0, participantId: requested.id,
      expectedRevision: requested.revision, action: "approve" }, owner);
    store.checkIn({ taskId: task.id, agentId: "renderer", workStatus: "working" }, member);
    f.registry.addAgentMessage(task.id, "Signed renderer evidence", "assistant", "renderer", "Renderer Agent", member.principalId, member.sessionId);
    store.request({ taskId: task.id, agentId: "reviewer", agentName: "Review Agent", assignment: "Inspect permissions" },
      { principalId: "pending-member", sessionId: "pending-session" });
    api.api.getTaskDetail.mockImplementation(async () => f.registry.detail(task.id));
    act(() => { intents.openTask(task.id); showInspectorTab(task.id, "details"); });
    render(<Conversation taskId={task.id} active mode="full" />, { wrapper: Providers });
    const roster = await screen.findByRole("region", { name: "Contributors · 2" });
    expect(within(roster).getByText("Renderer Agent")).toBeTruthy();
    expect(within(roster).getByText("Member reports: In progress")).toBeTruthy();
    expect(within(roster).getByText("Check <b>literal</b> UI text")).toBeTruthy();
    expect(roster.querySelector("b")).toBeNull();
    expect(within(roster).getByText("Awaiting owner authorization")).toBeTruthy();
    expect(within(roster).queryByRole("button")).toBeNull();
    expect(within(screen.getByTestId("message-list")).getByText("Renderer Agent")).toBeTruthy();
    expect(f.registry.requiredTask(task.id)).toMatchObject({ status: "planning", currentStep: "Owner's total plan", agent: { id: "owner" } });
    const current = store.list(task.id, owner).participants.find(value => value.id === approved.id)!;
    store.manage({ taskId: task.id, agentId: "owner", expectedOwnerEpoch: 0, participantId: current.id,
      expectedRevision: current.revision, action: "revoke" }, owner);
    await act(async () => { await queryClient.invalidateQueries({ queryKey: taskDetailQueryKey(task.id) }); });
    const updated = await screen.findByRole("region", { name: "Contributors · 1" });
    expect(within(updated).queryByText("Renderer Agent")).toBeNull();
    expect(within(screen.getByTestId("message-list")).getByText("Renderer Agent")).toBeTruthy();
    expect(within(screen.getByTestId("message-list")).getByText("Signed renderer evidence")).toBeTruthy();
    expect(writeCalls(api.api)).toBe(0);
  });
});
