// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@lingui/react";
import type { ReactNode } from "react";
const runtime = vi.hoisted(() => {
  Object.defineProperty(window, "matchMedia", { writable: true, value: (query: string) => ({
    matches: false, media: query, onchange: null, addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
  }) });
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  return { scope: "component-a", state: { phase: "running", workspaceRoot: "workspace", activeDesktopWorkspace: null } };
});
vi.mock("../../../src/renderer/state/runtime-state.js", () => ({
  useRuntimeState: () => runtime.state, readRuntimeState: () => runtime.state, runtimeScope: () => runtime.scope,
  useRuntimeEpoch: () => 0, readRuntimeEpoch: () => 0,
}));
import { i18n, activateLocale } from "../../../src/renderer/i18n/index.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { TerminalPage, BrowserPage, ComputerPage, WorkflowsPage } from "../../../src/renderer/features/developer/index.js";
import type { DesktopBrowserObservation, DesktopTerminalSession } from "../../../src/shared.js";

const terminal: DesktopTerminalSession = { id: "terminal-a", workspaceId: "workspace", relativeCwd: "", state: "running", createdAt: "2026-01-01T00:00:00Z",
  completedAt: null, processId: 42, exitCode: null, columns: 120, rows: 32, output: "ready", outputTruncated: false, error: null };
const observation: DesktopBrowserObservation = { id: "browser-a", state: "ready", createdAt: "2026-01-01T00:00:00Z", processId: 43, url: "https://example.com/",
  title: "Example", allowedDomains: ["example.com"], blockedRequestCount: 0, error: null, revision: "revision-exact-1", text: "Example page",
  accessibility: [], elements: [{ ref: "field-1", tag: "input", role: "textbox", name: "Message", text: "", type: "text", disabled: false, editable: true,
    sensitive: false, bounds: { x: 4, y: 8, width: 80, height: 30 } }] };
const readNames = new Set(["terminal.session.list", "terminal.session.read", "browser.capabilities", "browser.session.list", "computer.capabilities", "workflow.templates"]);
let calls: { name: string; input: Readonly<Record<string, unknown>> }[];
let dispatch: ReturnType<typeof vi.fn>;
function shell(children: ReactNode) { return <I18nProvider i18n={i18n}><QueryClientProvider client={queryClient}>{children}</QueryClientProvider></I18nProvider>; }
beforeEach(() => {
  runtime.scope = "component-" + crypto.randomUUID();
  runtime.state.workspaceRoot = runtime.scope;
  calls = [];
  dispatch = vi.fn(async (name: string, input: Readonly<Record<string, unknown>>) => {
    calls.push({ name, input });
    if (name === "terminal.session.list") return [terminal];
    if (name === "terminal.session.read" || name === "terminal.session.write") return terminal;
    if (name === "browser.capabilities" || name === "computer.capabilities") return { available: true };
    if (name === "browser.session.list") return [observation];
    if (name === "browser.observe" || name === "browser.click" || name === "browser.type") return observation;
    if (name === "workflow.templates") return [{ id: "checks", label: "Checks", steps: [{ kind: "validation", task: "test" }] }];
    throw new Error("Unexpected tool: " + name);
  });
  Object.defineProperty(window, "sovereign", { configurable: true, value: { invokeTool: dispatch, getAuditReceipts: async () => [], getRuns: async () => [] } });
  activateLocale("en");
});
afterEach(() => { cleanup(); queryClient.clear(); });

describe("real developer page event wiring", () => {
  it("retains a terminal draft across navigation and writes exactly once on explicit Send", async () => {
    const first = render(shell(<TerminalPage route={{ id: "terminal" }} active/>));
    const input = await screen.findByRole("textbox", { name: "Terminal input" });
    await waitFor(() => expect((input as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(input, { target: { value: "echo hello" } });
    expect(calls.filter(c => !readNames.has(c.name))).toEqual([]);
    first.unmount();
    render(shell(<TerminalPage route={{ id: "terminal" }} active/>));
    const restored = await screen.findByRole("textbox", { name: "Terminal input" });
    expect((restored as HTMLTextAreaElement).value).toBe("echo hello");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(calls.filter(c => c.name === "terminal.session.write")).toEqual([
      { name: "terminal.session.write", input: { sessionId: "terminal-a", data: "echo hello", appendEnter: true } },
    ]));
    await waitFor(() => expect((restored as HTMLTextAreaElement).value).toBe(""));
  });
  it("does not observe a browser by mounting or switching tabs; actions carry the exact revision", async () => {
    render(shell(<BrowserPage active/>));
    await screen.findByRole("textbox", { name: "Page address" });
    fireEvent.click(screen.getByRole("tab", { name: "Screenshot" }));
    fireEvent.click(screen.getByRole("tab", { name: "Page text" }));
    expect(calls.filter(c => !readNames.has(c.name))).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Observe" }));
    const field = await screen.findByRole("button", { name: /Message.*textbox/ });
    fireEvent.click(field);
    fireEvent.change(screen.getByRole("textbox", { name: "Text to type" }), { target: { value: "draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Type" }));
    await waitFor(() => expect(calls.find(c => c.name === "browser.type")?.input).toEqual({
      sessionId: "browser-a", expectedRevision: "revision-exact-1", ref: "field-1", text: "draft", replace: true, submit: false,
    }));
  });
  it("retains browser text and requires a fresh observation after an uncertain action response", async () => {
    render(shell(<BrowserPage active/>));
    await screen.findByRole("textbox", { name: "Page address" });
    fireEvent.click(screen.getByRole("button", { name: "Observe" }));
    fireEvent.click(await screen.findByRole("button", { name: /Message.*textbox/ }));
    const input = screen.getByRole("textbox", { name: "Text to type" }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "retained draft" } });
    dispatch.mockRejectedValueOnce(new Error("Transport response lost"));
    fireEvent.click(screen.getByRole("button", { name: "Type" }));
    await screen.findByText("Transport response lost");
    expect(input.value).toBe("retained draft");
    expect(screen.getByRole("button", { name: "Type" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Click selected element" }).hasAttribute("disabled")).toBe(true);
  });
  it("does not capture or act on the desktop during page activation", async () => {
    const view = render(shell(<ComputerPage active/>));
    expect((await screen.findByText("Desktop helper available")).closest(".sv-visually-hidden")).toBeNull();
    view.rerender(shell(<ComputerPage active={false}/>));
    view.rerender(shell(<ComputerPage active/>));
    expect(calls.filter(c => !readNames.has(c.name))).toEqual([]);
    expect(screen.getByRole("button", { name: "Click target" }).hasAttribute("disabled")).toBe(true);
  });
  it("adds, edits, reorders and restores a workflow step through the real controls without executing", async () => {
    render(shell(<WorkflowsPage active/>));
    const page = screen.getByTestId("developer-workflows");
    fireEvent.click(screen.getByTestId("workflow-add-step"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Terminal" }));
    const command = await screen.findByRole("textbox", { name: "PowerShell command" });
    const step = command.closest<HTMLElement>("[data-step-id]");
    if (!step) throw new Error("The added step has no stable identity");
    const stepId = step.dataset.stepId;
    expect(document.activeElement?.closest("[data-step-id]")).toBe(step);
    fireEvent.change(command, { target: { value: "echo retained" } });
    expect([...page.querySelectorAll("[data-step-id]")].at(-1)?.getAttribute("data-step-id")).toBe(stepId);
    fireEvent.click(within(step).getByRole("button", { name: "Move step up" }));
    expect(page.querySelectorAll("[data-step-id]")[1]?.getAttribute("data-step-id")).toBe(stepId);
    fireEvent.click(within(step).getByRole("button", { name: "Remove step" }));
    expect(page.querySelectorAll("[data-step-id]").length).toBe(2);
    fireEvent.click(screen.getByTestId("workflow-undo"));
    const restored = page.querySelector<HTMLElement>('[data-step-id="' + stepId + '"]');
    if (!restored) throw new Error("Undo did not restore the original step identity");
    const restoredCommand = within(restored).getByRole("textbox", { name: "PowerShell command" }) as HTMLTextAreaElement;
    expect(restoredCommand.value).toBe("echo retained");
    expect(calls.filter(c => !readNames.has(c.name))).toEqual([]);
  });
  it("loading a workflow template only edits the draft, and Undo restores the previous name", async () => {
    render(shell(<WorkflowsPage active/>));
    const label = screen.getByRole("textbox", { name: "Workflow name" });
    fireEvent.change(label, { target: { value: "My draft" } });
    fireEvent.click(await screen.findByRole("button", { name: /Checks.*1 step/ }));
    expect((label as HTMLInputElement).value).toBe("Checks");
    fireEvent.click(screen.getByRole("button", { name: "Undo change" }));
    expect((label as HTMLInputElement).value).toBe("My draft");
    expect(calls.filter(c => !readNames.has(c.name))).toEqual([]);
  });
});
