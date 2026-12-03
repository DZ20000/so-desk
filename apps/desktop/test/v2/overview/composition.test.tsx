// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearConnections, createConnectionApi, renderConnections } from "../connections/component-harness.js";
import { OverviewPage } from "../../../src/renderer/features/overview/index.js";
import { ConnectionDrawers } from "../../../src/renderer/features/connections/index.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { taskWorkspaceQueryKey } from "../../../src/renderer/features/tasks/queries.js";
import { readRoute } from "../../../src/renderer/state/router.js";
import { snapshot, workingTask } from "./fixtures.js";

afterEach(() => { cleanup(); clearConnections(); });
function compose(mode: "full" | "simple") {
  const f = createConnectionApi(); const tasks = snapshot([workingTask("composition-exact")]);
  const api = { ...f.api, getApprovals: vi.fn(async () => []), getTaskWorkspace: vi.fn(async () => tasks),
    sendTaskUserMessage: vi.fn(), invokeTool: vi.fn() };
  Object.defineProperty(window, "sovereign", { configurable: true, value: api });
  queryClient.setQueryData(taskWorkspaceQueryKey(), tasks);
  renderConnections(<><OverviewPage active mode={mode}/><ConnectionDrawers/></>);
  return api;
}
function expectNoWrites(api: ReturnType<typeof compose>) {
  for (const fn of [api.configureGeminiConnection, api.startGeminiConnection, api.stopGeminiConnection, api.configureSecureTunnel,
    api.startSecureTunnel, api.stopSecureTunnel, api.chooseWorkspace, api.start, api.stop, api.sendTaskUserMessage, api.invokeTool]) {
    expect(fn).not.toHaveBeenCalled();
  }
}
describe("Overview composed with actual connection controls", () => {
  it("renders one compact summary and opens the real Gemini drawer without starting or saving anything", async () => {
    const api = compose("full");
    expect(screen.getAllByTestId("connection-summary")).toHaveLength(1);
    expect(screen.queryByTestId("overview-connections")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Gemini:/ }));
    await screen.findByRole("dialog", { name: "Gemini configuration" });
    expect((screen.getByTestId("gemini-public-url") as HTMLInputElement).value).toBe("https://gateway.example/mcp");
    fireEvent.click(screen.getByTestId("gemini-cancel"));
    await waitFor(() => expect(screen.queryByTestId("gemini-drawer")).toBeNull());
    fireEvent.click(screen.getByTestId("task-entry"));
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: "composition-exact" });
    expectNoWrites(api);
  });
  it("opens Gemini from the actual compact RAC summary with Enter and retains a single Simple task list", async () => {
    const api = compose("simple");
    expect(screen.queryByTestId("overview-connections")).toBeNull();
    const summary = screen.getByRole("button", { name: /^Gemini:/ });
    summary.focus();
    fireEvent.keyDown(summary, { key: "Enter", code: "Enter", keyCode: 13 });
    fireEvent.keyUp(summary, { key: "Enter", code: "Enter", keyCode: 13 });
    await screen.findByRole("dialog", { name: "Gemini configuration" });
    fireEvent.click(screen.getByTestId("gemini-close"));
    await waitFor(() => expect(screen.queryByTestId("gemini-drawer")).toBeNull());
    expect(screen.getAllByTestId("task-entry")).toHaveLength(1);
    expectNoWrites(api);
  });
});
