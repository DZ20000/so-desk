import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { containedPath, readFixture } from "./ui-acceptance-fixture.mjs";
import { assertActive, browser, requireValue, samePath, setWindowContentSize, testId, waitFor } from "./ui-acceptance-browser.mjs";
import { setPreferences } from "./ui-acceptance-matrix.mjs";
import { connectMcp } from "./ui-acceptance-protocol.mjs";
import { verifyTaskWindows } from "./ui-acceptance-task-windows.mjs";

export { prepare } from "./ui-acceptance-fixture.mjs";

/** Focused native diagnosis; the complete acceptance suite remains a separate gate. */
export async function run(input) {
  const { driver, directory, signal } = input;
  assertActive(signal);
  const fixture = await readFixture(directory), ui = browser(driver, signal), checks = {}, artifacts = [];
  const wait = (read, description, timeoutMs) => waitFor(read, description, timeoutMs, signal);
  const check = (name, condition) => {
    checks[name] = condition === true;
    requireValue(checks[name], "Acceptance check failed: " + name + ".");
  };
  const capture = async (name, metadata = {}) => {
    requireValue(/^[a-z0-9-]+\.png$/u.test(name), "Acceptance screenshot name is invalid.");
    const encoded = await driver.command("/screenshot");
    requireValue(typeof encoded === "string" && encoded.length <= 24 * 1024 * 1024, "Acceptance screenshot is invalid or too large.");
    const data = Buffer.from(encoded, "base64");
    requireValue(data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), "Acceptance screenshot was not PNG.");
    await writeFile(containedPath(directory, join(directory, name)), data, { flag: "wx" });
    artifacts.push({ path: name, ...metadata });
  };
  const context = { ...input, ui, wait, check, capture, fixture };
  const evidence = {
    schemaVersion: "scr.tauri-ui-task-windows-focused/v1",
    canonicalNativeAcceptance: false,
    checks, artifacts,
  };
  let mcp = null, heartbeatTimer = null, heartbeatPending = null, heartbeatError = null;
  const stopHeartbeat = async () => {
    if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
    heartbeatTimer = null;
    await heartbeatPending;
  };
  try {
    await wait(() => ui.read("return document.querySelector('[data-testid=startup-state]')?.dataset.phase==='ready';"), "real V2 startup ready");
    if (await ui.read("return $visible('[data-testid=app-root]')?.dataset.uiMode==='simple';")) {
      await ui.pointer(testId("exit-simple"));
      await wait(() => ui.read("return $visible('[data-testid=app-root]')?.dataset.uiMode==='full';"), "Full mode initial entry");
    }
    await setWindowContentSize(driver, 1360, 860, signal);
    await setPreferences(context, { language: "zh-CN", theme: "dark", scale: "1", reducedMotion: true });
    const state = await ui.control("state.get");
    check("focused-isolated-running-workspace", state?.phase === "running" && samePath(state.workspaceRoot, fixture.workspaceDirectory));
    await mkdir(containedPath(directory, fixture.archiveProjectRoot), { recursive: false });
    await ui.control("permission.set", { profile: "workspace" });
    mcp = await connectMcp(await ui.control("connection.bundle"), signal);
    const agentId = "ui-acceptance-live-agent", agentName = "Acceptance live Agent";
    const live = await mcp.tool("tasks.create", {
      projectRoot: fixture.workspaceDirectory, projectName: "Acceptance live project",
      title: "Acceptance live Agent task", category: "testing", status: "running",
      summary: "Verify independent native Task windows.", currentStep: "Verify native Task window interactions",
      agentId, agentName, idempotencyKey: "ui-acceptance-task-windows-focused",
    });
    check("focused-live-task-created-through-mcp", typeof live?.id === "string" && live.agent?.presence === "online");
    heartbeatTimer = setInterval(() => {
      if (heartbeatPending !== null || heartbeatError !== null) return;
      heartbeatPending = mcp.tool("tasks.heartbeat", { taskId: live.id, agentId, agentName, status: "running" })
        .catch(error => { heartbeatError = error; }).finally(() => { heartbeatPending = null; });
    }, 5_000);
    heartbeatTimer.unref();
    const taskWindows = await verifyTaskWindows(context, { live });
    await stopHeartbeat();
    check("focused-live-heartbeat-maintained", heartbeatError === null);
    assertActive(signal);
    return { ...evidence, passed: true, taskWindows };
  } catch (error) {
    let captureError = null;
    try { await capture("failure-task-windows-focused.png"); }
    catch (failure) { captureError = failure instanceof Error ? failure.message : String(failure); }
    await writeFile(containedPath(directory, join(directory, "failure.json")), JSON.stringify({
      ...evidence, passed: false, stage: "task-windows-focused",
      error: error instanceof Error ? error.message : String(error), captureError,
      driverTransport: driver.transportDiagnostics?.() ?? null,
      windowMeasurements: driver.windowMeasurements ?? [],
    }, null, 2) + "\n", { flag: "wx" });
    throw error;
  } finally {
    await stopHeartbeat();
    await mcp?.close();
  }
}
