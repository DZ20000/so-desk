// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { clearConnections, createConnectionApi, deferred, renderConnections } from "./component-harness.js";
import { ConnectionCards, ConnectionDrawers, ConnectionStatusButton } from "../../../src/renderer/features/connections/index.js";
import { ToastRegion } from "../../../src/renderer/ui/index.js";
import { intents, readRoute } from "../../../src/renderer/state/router.js";
import { activateLocale } from "../../../src/renderer/i18n/index.js";
import { geminiStatusKey } from "../../../src/renderer/features/connections/actions.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import type { DesktopGeminiConnectionStatus } from "../../../src/shared.js";

afterEach(() => { cleanup(); clearConnections(); vi.restoreAllMocks(); });
function surface() { return renderConnections(<><ConnectionCards active /><ConnectionDrawers /><ToastRegion /></>); }
async function openGemini() {
  const trigger = screen.getByTestId("gemini-config");
  trigger.focus(); fireEvent.click(trigger);
  await screen.findByTestId("gemini-public-url");
  return trigger;
}
async function choose(testId: string, label: string) {
  const trigger = screen.getByTestId(testId); expect(trigger.tagName).toBe("BUTTON");
  fireEvent.click(trigger); fireEvent.click(await screen.findByRole("option", { name: label }));
}

describe("Connections through actual React Aria controls", () => {
  it("opens from the card, preserves a draft across route/status changes, and Cancel discards it without saving or starting", async () => {
    const fixture = createConnectionApi(); surface();
    const trigger = await openGemini(); const original = fixture.gemini().configuration!.publicMcpUrl;
    const input = screen.getByTestId("gemini-public-url") as HTMLInputElement;
    expect(input.tagName).toBe("INPUT");
    fireEvent.change(input, { target: { value: "https://edited.example/mcp" } });
    act(() => intents.openTasksBrowser());
    fixture.changeGemini({ phase: "listening", listenEndpoint: "http://127.0.0.1:18410/mcp" });
    expect(input.value).toBe("https://edited.example/mcp");
    expect(screen.getByTestId("gemini-dirty").getAttribute("data-dirty")).toBe("true");
    fireEvent.click(screen.getByTestId("gemini-cancel"));
    await waitFor(() => expect(screen.queryByTestId("gemini-drawer")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(fixture.api.configureGeminiConnection).not.toHaveBeenCalled();
    expect(fixture.api.startGeminiConnection).not.toHaveBeenCalled();
    await openGemini();
    expect((screen.getByTestId("gemini-public-url") as HTMLInputElement).value).toBe(original);
    await waitFor(() => expect(screen.getByTestId("gemini-drawer").contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("gemini-drawer")).toBeNull());
    expect(fixture.api.configureGeminiConnection).not.toHaveBeenCalled();
  });

  it("uses explicit protected keep/replace/forget drafts, nested Cancel writes nothing, and Save never starts the listener", async () => {
    const fixture = createConnectionApi(); surface(); await openGemini();
    fireEvent.click(screen.getByTestId("gemini-protected-open"));
    expect(screen.queryByTestId("gemini-owner-subject")).toBeNull();
    await choose("gemini-owner-action", "Replace");
    const owner = screen.getByTestId("gemini-owner-subject") as HTMLInputElement;
    expect(owner.type).toBe("password"); expect(owner.value).toBe("");
    fireEvent.change(owner, { target: { value: "discarded-owner" } });
    fireEvent.click(screen.getByTestId("gemini-protected-cancel"));
    expect(fixture.api.configureGeminiConnection).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("gemini-protected-open"));
    expect(screen.getByTestId("gemini-owner-action").getAttribute("data-value")).toBe("keep");
    await choose("gemini-owner-action", "Replace");
    fireEvent.change(screen.getByTestId("gemini-owner-subject"), { target: { value: "new-owner" } });
    await choose("gemini-authorization-action", "Clear");
    fireEvent.click(screen.getByTestId("gemini-protected-apply"));
    expect(fixture.api.configureGeminiConnection).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("gemini-save"));
    await waitFor(() => expect(fixture.api.configureGeminiConnection).toHaveBeenCalledOnce());
    expect(fixture.api.configureGeminiConnection.mock.calls[0]![0]).toMatchObject({
      ownerSubject: { action: "replace", value: "new-owner" }, introspectionAuthorization: { action: "forget" },
    });
    await waitFor(() => expect(screen.getByTestId("gemini-dirty").getAttribute("data-dirty")).toBe("false"));
    expect(screen.getByTestId("gemini-protected-presence").getAttribute("data-has-introspection-authorization")).toBe("false");
    expect(screen.queryByDisplayValue("new-owner")).toBeNull();
    expect(fixture.api.startGeminiConnection).not.toHaveBeenCalled();
    expect(fixture.api.stopGeminiConnection).not.toHaveBeenCalled();
  });

  it("requires an import preview, rejects protected fields, and applies only public draft fields until explicit Save", async () => {
    const fixture = createConnectionApi(); surface(); await openGemini();
    fireEvent.click(screen.getByTestId("gemini-import-open"));
    const input = screen.getByTestId("gemini-import-json");
    const publicFields = { ...fixture.gemini().configuration!, clientId: "reviewed-client" };
    fireEvent.change(input, { target: { value: JSON.stringify({ ...publicFields, ownerSubject: "must-not-import" }) } });
    fireEvent.click(screen.getByTestId("gemini-import-preview"));
    expect((screen.getByTestId("gemini-review-apply") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId("gemini-import-review")).toBeNull();
    fireEvent.change(input, { target: { value: JSON.stringify(publicFields) } });
    fireEvent.click(screen.getByTestId("gemini-import-preview"));
    await screen.findByTestId("gemini-import-review");
    fireEvent.click(screen.getByTestId("gemini-review-apply"));
    expect((screen.getByTestId("gemini-client-id") as HTMLInputElement).value).toBe("reviewed-client");
    expect(fixture.api.configureGeminiConnection).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("gemini-save"));
    await waitFor(() => expect(fixture.api.configureGeminiConnection).toHaveBeenCalledOnce());
    expect(fixture.api.configureGeminiConnection.mock.calls[0]![0]).toMatchObject({
      ...publicFields, ownerSubject: { action: "keep" }, introspectionAuthorization: { action: "keep" },
    });
    expect(fixture.api.startGeminiConnection).not.toHaveBeenCalled();
  });

  it("retains dirty edits on an uncertain save, prevents parallel replay, and never invents success", async () => {
    const fixture = createConnectionApi(); const pending = deferred<DesktopGeminiConnectionStatus>();
    fixture.api.configureGeminiConnection.mockImplementationOnce(() => pending.promise);
    surface(); await openGemini();
    fireEvent.change(screen.getByTestId("gemini-client-id"), { target: { value: "keep-this-draft" } });
    const save = screen.getByTestId("gemini-save"); fireEvent.click(save); fireEvent.click(save);
    expect(fixture.api.configureGeminiConnection).toHaveBeenCalledOnce();
    expect((screen.getByTestId("gemini-cancel") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => pending.reject(new Error("Transport response lost")));
    await screen.findByText(/Could not confirm the save/);
    expect((screen.getByTestId("gemini-client-id") as HTMLInputElement).value).toBe("keep-this-draft");
    expect(screen.getByTestId("gemini-dirty").getAttribute("data-dirty")).toBe("true");
    expect(fixture.api.configureGeminiConnection).toHaveBeenCalledOnce();
    expect(fixture.api.startGeminiConnection).not.toHaveBeenCalled();
  });

  it("uses the shared action lock across two visible connection surfaces and reports an actual start failure", async () => {
    const fixture = createConnectionApi(); const pending = deferred<DesktopGeminiConnectionStatus>();
    fixture.api.startGeminiConnection.mockImplementationOnce(() => pending.promise);
    renderConnections(<><ConnectionCards active /><ConnectionCards active /><ToastRegion /></>);
    const buttons = Array.from(document.querySelectorAll('[data-connection="gemini"]')).map(row => within(row as HTMLElement).getByRole("button", { name: "Start" }));
    fireEvent.click(buttons[0]!); fireEvent.click(buttons[1]!);
    expect(fixture.api.startGeminiConnection).toHaveBeenCalledOnce();
    await act(async () => pending.resolve({ ...fixture.gemini(), phase: "error", lastError: "Listener cannot bind the selected port." }));
    await screen.findByText("Listener cannot bind the selected port.");
    expect(screen.queryByText("Gemini listener started.")).toBeNull();
  });

  it("opens real drawers from the compact summary and the global popover, with no consequential mount effects", async () => {
    const fixture = createConnectionApi();
    renderConnections(<><ConnectionCards active compact /><ConnectionStatusButton compact /><ConnectionDrawers /></>);
    fireEvent.click(screen.getByRole("button", { name: /^Gemini:/ }));
    await screen.findByTestId("gemini-drawer");
    fireEvent.click(screen.getByTestId("gemini-close"));
    await waitFor(() => expect(screen.queryByTestId("gemini-drawer")).toBeNull());
    fireEvent.click(screen.getByTestId("connection-status"));
    const popup = await screen.findByTestId("connection-popover");
    fireEvent.click(within(popup).getByRole("button", { name: "Host and advanced connections" }));
    await screen.findByTestId("host-drawer");
    await waitFor(() => expect(screen.queryByTestId("connection-popover")).toBeNull());
    expect(fixture.api.start).not.toHaveBeenCalled();
    expect(fixture.api.startGeminiConnection).not.toHaveBeenCalled();
    expect(fixture.api.startSecureTunnel).not.toHaveBeenCalled();
    expect(fixture.api.configureGeminiConnection).not.toHaveBeenCalled();
  });

  it("keeps the fallback bridge draft local until Save and copies bundles through the native API", async () => {
    const fixture = createConnectionApi(); surface();
    fireEvent.click(screen.getByTestId("host-config")); await screen.findByTestId("host-drawer");
    fireEvent.change(screen.getByTestId("host-bridge-url"), { target: { value: "https://bridge.example/mcp" } });
    expect(fixture.api.setWebBridgeUrl).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("host-bridge-save"));
    await waitFor(() => expect(fixture.api.setWebBridgeUrl).toHaveBeenCalledWith("https://bridge.example/mcp"));
    await waitFor(() => expect((screen.getByTestId("host-copy-bundle") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("host-copy-bundle"));
    await waitFor(() => expect(fixture.api.copyConnectionBundle).toHaveBeenCalledOnce());
    expect(fixture.api.start).not.toHaveBeenCalled();
    await waitFor(() => expect((screen.getByTestId("host-bridge-clear") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("host-bridge-clear"));
    await waitFor(() => expect(fixture.api.setWebBridgeUrl).toHaveBeenLastCalledWith(null));
  });

  it("does not start ChatGPT when the native configuration response fails to confirm the requested Tunnel ID", async () => {
    const fixture = createConnectionApi();
    fixture.api.configureSecureTunnel.mockImplementationOnce(async () => fixture.state());
    surface(); fireEvent.click(screen.getByTestId("chatgpt-config"));
    await screen.findByTestId("chatgpt-tunnel-id");
    const requested = "tunnel_" + "b".repeat(32);
    fireEvent.change(screen.getByTestId("chatgpt-tunnel-id"), { target: { value: requested } });
    fireEvent.click(screen.getByTestId("chatgpt-save-start"));
    await waitFor(() => expect(fixture.api.configureSecureTunnel).toHaveBeenCalledOnce());
    await screen.findByTestId("chatgpt-error");
    expect(fixture.api.startSecureTunnel).not.toHaveBeenCalled();
    expect((screen.getByTestId("chatgpt-tunnel-id") as HTMLInputElement).value).toBe(requested);
  });

  it("keeps Chinese configuration controls bound to the same APIs and routes Host management to Security", async () => {
    const fixture = createConnectionApi(); act(() => activateLocale("zh-CN")); surface();
    fireEvent.click(screen.getByRole("button", { name: "配置 Gemini" }));
    await screen.findByLabelText("公网 MCP 地址");
    fireEvent.click(screen.getByTestId("gemini-close"));
    fireEvent.click(screen.getByRole("button", { name: "主机与高级连接" }));
    const host = await screen.findByTestId("host-drawer");
    fireEvent.click(within(host).getByRole("button", { name: "管理" }));
    expect(readRoute()).toEqual({ id: "settings", section: "security", workspaceId: "demo-workspace" });
    expect(fixture.api.chooseWorkspace).not.toHaveBeenCalled();
  });
  it("does not let a previous host save response replace current status or clear the draft after a restart", async () => {
    const fixture = createConnectionApi(); const pending = deferred<DesktopGeminiConnectionStatus>();
    fixture.api.configureGeminiConnection.mockImplementationOnce(() => pending.promise);
    surface(); await openGemini();
    const edited = "restart-safe-draft";
    fireEvent.change(screen.getByTestId("gemini-client-id"), { target: { value: edited } });
    fireEvent.click(screen.getByTestId("gemini-save"));
    const oldReply = { ...fixture.gemini(), configuration: { ...fixture.gemini().configuration!, clientId: edited } };
    fixture.changeState({ credentialGeneration: 2 });
    // The form remains mounted while the new lifecycle query has no data and the lock is held.
    expect((screen.getByTestId("gemini-client-id") as HTMLInputElement).value).toBe(edited);
    fixture.changeGemini({ configuration: { ...fixture.gemini().configuration!, clientId: "current-host" } });
    await act(async () => pending.resolve(oldReply));
    await screen.findByText(/Could not confirm the save/);
    expect((queryClient.getQueryData(geminiStatusKey()) as DesktopGeminiConnectionStatus).configuration!.clientId).toBe("current-host");
    expect((screen.getByTestId("gemini-client-id") as HTMLInputElement).value).toBe(edited);
    expect(screen.getByTestId("gemini-dirty").getAttribute("data-dirty")).toBe("true");
    expect(fixture.api.configureGeminiConnection).toHaveBeenCalledOnce();
  });

  it("reports that Stop did not complete when the native listener is still active", async () => {
    const fixture = createConnectionApi();
    fixture.changeGemini({ phase: "listening", listenEndpoint: "http://127.0.0.1:18410/mcp" });
    fixture.api.stopGeminiConnection.mockImplementationOnce(async () => fixture.gemini());
    surface();
    const row = document.querySelector('[data-connection="gemini"]') as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "Stop" }));
    await screen.findByText("The Gemini listener did not stop.");
    expect(screen.queryByText("Gemini listener stopped.")).toBeNull();
    expect(fixture.api.stopGeminiConnection).toHaveBeenCalledOnce();
  });

  it("copies the actual saved tunnel ID from the overflow menu without substituting the configured endpoint", async () => {
    const fixture = createConnectionApi();
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    surface();
    fireEvent.click(screen.getByRole("button", { name: "More actions for ChatGPT" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy tunnel ID" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(fixture.state().secureTunnel.tunnelId));
    expect(writeText).toHaveBeenCalledOnce();
  });

});
