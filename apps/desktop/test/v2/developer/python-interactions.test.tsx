// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
vi.hoisted(() => {
  // JSDOM does not implement Range geometry; these tests exercise editor events, not layout.
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => new DOMRect() });
});
import { EditorView } from "@codemirror/view";
import type { DesktopRunRecord, DesktopRunSummary } from "../../../src/shared.js";
import { PythonPage } from "../../../src/renderer/features/developer/python-page.js";
import { RunOutput } from "../../../src/renderer/features/developer/run-output.js";
import { readRoute } from "../../../src/renderer/state/router.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { createConnectionApi, renderConnections, deferred } from "../connections/component-harness.js";

function run(id: string): DesktopRunRecord {
  return { schemaVersion: "scr.run/v1", id, kind: "python", label: "Python " + id, workspaceId: "demo-workspace",
    state: "running", createdAt: "2026-01-01T00:00:00Z", startedAt: "2026-01-01T00:00:00Z",
    completedAt: null, exitCode: null, signal: null, durationMs: 0, outputTruncated: false,
    cancelRequested: false, metadata: {}, stdout: "  <literal>中文 " + id + "</literal>\n", stderr: "warning: " + id + "\n" };
}
function summary(record: DesktopRunRecord): DesktopRunSummary {
  const { stdout, stderr, ...base } = record;
  return { ...base, stdoutBytes: stdout.length, stderrBytes: stderr.length };
}
function setup() {
  queryClient.clear();
  const f = createConnectionApi();
  f.changeState({ workspaceRoot: "C:/Projects/" + crypto.randomUUID() });
  let records: DesktopRunRecord[] = [];
  const api = { ...f.api,
    getAuditReceipts: vi.fn(async () => []),
    getRuns: vi.fn(async () => records.map(summary)),
    getRun: vi.fn(async (id: string) => records.find(r => r.id === id) ?? run(id)),
    invokeTool: vi.fn(async (name: string, _input: Readonly<Record<string, unknown>>) => {
      if (name === "python.capabilities") return { available: true, implementation: "CPython", version: "3.12.0", launcher: "python" };
      if (name === "python.start") { const record = run("started"); records = [record]; return record; }
      throw new Error("Unexpected tool: " + name);
    }),
    cancelRun: vi.fn(async (id: string) => {
      const record = { ...run(id), cancelRequested: true }; records = [record]; return record;
    }),
  };
  Object.defineProperty(window, "sovereign", { configurable: true, value: api });
  return api;
}
afterEach(() => { cleanup(); queryClient.clear(); });

it("sends literal CodeMirror source and draft settings only on Run, then cancels the exact current run once", async () => {
  const api = setup(); renderConnections(<PythonPage active/>);
  await screen.findByText("Python available");
  const editor = EditorView.findFromDOM(screen.getByRole("textbox", { name: "Python source" }));
  if (!editor) throw new Error("The actual CodeMirror editor did not mount");
  const code = "print('中文 <raw>')\n";
  act(() => editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: code } }));
  fireEvent.change(screen.getByRole("textbox", { name: "Working directory" }), { target: { value: " src " } });
  fireEvent.change(screen.getByRole("spinbutton", { name: "Timeout (seconds)" }), { target: { value: "20" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Output files" }), { target: { value: "out/a.txt\nout/b.txt" } });
  expect(api.invokeTool.mock.calls.filter(([name]) => name !== "python.capabilities")).toEqual([]);
  fireEvent.click(screen.getByTestId("python-run"));
  await waitFor(() => expect(api.invokeTool).toHaveBeenCalledWith("python.start", {
    mode: "code", code, cwd: "src", timeoutMs: 20_000, artifactPaths: ["out/a.txt", "out/b.txt"],
  }));
  await screen.findByText(/<literal>中文 started<\/literal>/);
  expect(document.querySelector("literal")).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "stderr" }));
  await screen.findByText("warning: started");
  fireEvent.click(screen.getByTestId("python-cancel"));
  await waitFor(() => expect(api.cancelRun).toHaveBeenCalledExactlyOnceWith("started"));
  await waitFor(() => expect(screen.getByTestId("python-cancel").hasAttribute("disabled")).toBe(true));
  fireEvent.click(screen.getByTestId("python-cancel"));
  expect(api.cancelRun).toHaveBeenCalledOnce();
  expect(editor.state.doc.toString()).toBe(code);
});

it("clears stale output while switching and never accepts the abandoned run after the new one", async () => {
  const api = setup(), a = deferred<DesktopRunRecord>(), b = deferred<DesktopRunRecord>();
  api.getRun.mockImplementation(id => id === "a" ? a.promise : b.promise);
  const view = renderConnections(<RunOutput runId="a" active owner="python"/>);
  await waitFor(() => expect(api.getRun).toHaveBeenCalledWith("a"));
  view.rerender(<RunOutput runId="b" active owner="python"/>);
  await waitFor(() => expect(api.getRun).toHaveBeenCalledWith("b"));
  expect(screen.getByTestId("python-cancel").hasAttribute("disabled")).toBe(true);
  await act(async () => { b.resolve(run("b")); });
  await screen.findByText(/<literal>中文 b<\/literal>/);
  await act(async () => { a.resolve(run("a")); });
  expect(screen.queryByText(/<literal>中文 a<\/literal>/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Details" }));
  expect(readRoute()).toEqual({ id: "tasks", view: "runs", runId: "b" });
  fireEvent.click(screen.getByTestId("python-cancel"));
  await waitFor(() => expect(api.cancelRun).toHaveBeenCalledExactlyOnceWith("b"));
});

it("shows a rejected detail as a read error and leaves Cancel unavailable", async () => {
  const api = setup(); api.getRun.mockResolvedValueOnce(run("foreign"));
  renderConnections(<RunOutput runId="selected" active owner="python"/>);
  await screen.findByText("Could not refresh. Existing content is retained.");
  const detail = screen.getAllByRole("button", { name: "Details" }).find(button => button.hasAttribute("aria-expanded"));
  if (!detail) throw new Error("The read error has no details disclosure");
  fireEvent.click(detail);
  await screen.findByText("The returned run ID does not match the requested run.");
  expect(screen.queryByText(/<literal>中文 foreign<\/literal>/)).toBeNull();
  expect(screen.getByTestId("python-cancel").hasAttribute("disabled")).toBe(true);
  expect(api.cancelRun).not.toHaveBeenCalled();
});
