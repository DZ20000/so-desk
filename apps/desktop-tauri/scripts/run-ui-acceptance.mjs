import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  acceptanceEnvironment, cleanupAcceptanceStorage, createAcceptanceRun, requestAcceptanceStop, sealTaskFixture,
  verifyAcceptanceExecutable, verifyAcceptanceReadiness, verifyOwnedRun,
} from "./ui-acceptance-environment.mjs";
import { readWebViewDriverVersion, startWebViewDriver, unusedLoopbackPort, verifyOwnedWebView2, waitForOwnedProcessesExit, webViewDriverCompatibility } from "./ui-acceptance-webdriver.mjs";
import { resizeOwnedWindowContent, restoreOwnedMinimizedWindow } from "./ui-acceptance-window-size.mjs";
import { startNativeWindowReader } from "./ui-acceptance-native-window.mjs";

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function parseArguments(argv) {
  const options = { hold: false };
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (name === "--hold") options.hold = true;
    else if (["--executable", "--driver", "--scenario"].includes(name)) {
      const value = argv[++index];
      if (!value || value.startsWith("--")) throw new Error(`Missing ${name} value.`);
      options[name.slice(2)] = value;
    } else throw new Error("Use --executable <checkout exe> --driver <matching msedgedriver.exe> [--scenario <script>] [--hold].");
  }
  if (!options.executable || !options.driver) throw new Error("An explicit checkout executable and matching Edge WebDriver are required.");
  return options;
}

async function scenarioModule(path) {
  if (path === undefined) return null;
  const canonical = await realpath(resolve(path));
  const scriptsRoot = await realpath(join(PROJECT_ROOT, "scripts"));
  const part = relative(scriptsRoot, canonical);
  if (!part || part === ".." || part.startsWith(`..${sep}`) || isAbsolute(part) || !part.endsWith(".mjs")) {
    throw new Error("Acceptance scenarios must be source modules in this checkout's Tauri scripts directory.");
  }
  return await import(pathToFileURL(canonical).href);
}

export async function runAcceptance(options) {
  if (process.platform !== "win32") throw new Error("Real Tauri acceptance requires Windows/WebView2.");
  const executable = await verifyAcceptanceExecutable(options.executable, PROJECT_ROOT);
  const driverExecutable = await realpath(resolve(options.driver));
  const scenario = await scenarioModule(options.scenario);
  if (scenario !== null && typeof scenario.run !== "function") throw new Error("The acceptance scenario must export run().");
  const parent = join(PROJECT_ROOT, "artifacts");
  await mkdir(parent, { recursive: true });
  const run = await createAcceptanceRun(parent, await unusedLoopbackPort());
  const environment = acceptanceEnvironment(run);
  let app;
  let driver;
  let nativeReader;
  let closed = false;
  let childError;
  let spawned = false;
  let hasProcessInventory = false;
  let interruption;
  let ownedProcesses = [];
  let expectedProcess;
  let primaryError;
  let latestProcessProof;
  let processProofSequence = 0;
  const processProofRecords = [];
  const recordProcessProof = async (observed, phase) => {
    const records = new Map([...ownedProcesses, ...observed.processes].map((entry) => [`${entry.processId}:${entry.startedAt}`, entry]));
    ownedProcesses = [...records.values()];
    hasProcessInventory = true;
    const sequence = ++processProofSequence;
    const path = `process-proof-${String(sequence).padStart(4, "0")}.json`;
    const processProof = { ...observed, processes: ownedProcesses };
    const bytes = JSON.stringify({ schemaVersion: "scr.tauri-ui-process-proof/v1", runId: run.runId,
      sequence, phase, observedAt: new Date().toISOString(), observedProcesses: observed.processes, processProof }, null, 2) + "\n";
    await writeFile(join(run.root, path), bytes, { flag: "wx" });
    const evidence = { path, sequence, sha256: createHash("sha256").update(bytes).digest("hex") };
    processProofRecords.push(evidence);
    latestProcessProof = { ...processProof, evidence };
    return latestProcessProof;
  };
  const lifetime = new AbortController();
  const onInterrupt = () => { interruption = true; lifetime.abort(); };
  process.once("SIGINT", onInterrupt);
  process.once("SIGTERM", onInterrupt);
  try {
    await verifyOwnedRun(run, { fresh: true });
    await scenario?.prepare?.({
      directory: run.root, userDataDirectory: join(run.root, "runtime"), workspaceDirectory: join(run.root, "workspace"),
      signal: lifetime.signal,
    });
    await sealTaskFixture(run);
    await verifyOwnedRun(run, { fresh: true });
    expectedProcess = { parentProcessId: process.pid, executable: executable.executable, startedAfter: new Date(Date.now() - 5000).toISOString() };
    app = spawn(executable.executable, [], {
      shell: false, windowsHide: true, stdio: "ignore", env: environment,
    });
    app.on("error", (error) => { childError = error; });
    app.on("spawn", () => { spawned = true; });
    app.on("close", () => { closed = true; });
    const deadline = Date.now() + 30_000;
    let report;
    while (Date.now() < deadline && !interruption) {
      if (childError || closed) throw new Error("The isolated Tauri process exited before readiness.");
      report = await readFile(join(run.root, "ready.json"), "utf8").then(JSON.parse).catch(() => null);
      if (report !== null) break;
      await delay(100);
    }
    if (!verifyAcceptanceReadiness(run, report, app.pid)) throw new Error("The Tauri isolation/readiness evidence is incomplete.");
    const initialProcessProof = await verifyOwnedWebView2(app.pid, run.debugPort, join(run.root, "webview"), environment, expectedProcess);
    const runtimeProcessId = report.resources.processes.find((entry) => entry.role === "runtime-host").processId;
    if (!initialProcessProof.processes.some((entry) => entry.processId === runtimeProcessId)) throw new Error("RuntimeHost process ownership was not verified.");
    const processProof = await recordProcessProof(initialProcessProof, "initial");
    const refreshProcessProof = async () => recordProcessProof(
      await verifyOwnedWebView2(app.pid, run.debugPort, join(run.root, "webview"), environment, expectedProcess), "refresh");
    const driverCompatibility = webViewDriverCompatibility(
      await readWebViewDriverVersion(driverExecutable, environment), processProof.runtimeVersion);
    await writeFile(join(run.root, "driver-compatibility.json"), JSON.stringify(driverCompatibility, null, 2) + "\n", { flag: "wx" });
    if (!driverCompatibility.compatible) throw Object.assign(
      new Error("Edge WebDriver " + driverCompatibility.driverVersion + " does not match the owned WebView2 runtime " +
        driverCompatibility.runtimeVersion + " in its first three version parts; no driver was attached."),
      { code: "WEBVIEW2_DRIVER_VERSION_MISMATCH", driverCompatibility });
    driver = await startWebViewDriver(driverExecutable, report.uiAcceptance.debuggerAddress, environment, lifetime.signal);
    let mainWindowId;
    const originalIdentity = processProof.processes.find(entry => entry.processId === app.pid);
    nativeReader = await startNativeWindowReader(app.pid,
      { startedAt: originalIdentity.startedAt, executable: executable.executable }, environment, lifetime.signal);
    driver.readNativeWindow = async () => {
      const value = await nativeReader.read(mainWindowId);
      mainWindowId ??= value.windowId;
      return value;
    };
    const ownedWindowContext = async () => {
      if (closed || childError || lifetime.signal.aborted) throw new Error("The owned native window is no longer available.");
      await refreshProcessProof();
      const window = await driver.readNativeWindow();
      return { processId: app.pid, startedAt: originalIdentity.startedAt,
        executable: executable.executable, windowId: window.windowId, environment };
    };
    driver.resizeNativeClient = async (width, height) =>
      resizeOwnedWindowContent({ ...await ownedWindowContext(), width, height });
    driver.restoreNativeWindow = async () =>
      restoreOwnedMinimizedWindow(await ownedWindowContext());
    driver.windowMeasurements = [];
    const url = await driver.command("/url");
    if (typeof url !== "string" || !/^(?:https?:\/\/tauri\.localhost|tauri:\/\/localhost)\//u.test(url)) {
      throw new Error("WebDriver did not attach to this app's built-in Tauri renderer.");
    }
    const webview = await driver.command("/execute/sync", "POST", {
      script: "return {tauri: !!window.__TAURI_INTERNALS__, width: innerWidth, height: innerHeight, pixelRatio: devicePixelRatio, title: document.title};",
      args: [],
    });
    if (webview.tauri !== true) throw new Error("The native Tauri transport is unavailable.");
    const scenarioResult = scenario === null ? null : await scenario.run({ driver, directory: run.root, processId: app.pid,
      processProof, refreshProcessProof, debuggerAddress: report.uiAcceptance.debuggerAddress, executable: executable.executable, environment, signal: lifetime.signal });
    const result = {
      schemaVersion: "scr.tauri-ui-acceptance-result/v1",
      runId: run.runId, processId: app.pid, executable,
      isolation: report.uiAcceptance, processProof: latestProcessProof, initialProcessProof: processProof,
      processProofRecords: [...processProofRecords], processExitObservation: "process-exit-observation.json",
      childExitObservation: "acceptance-child-exit-observation.json", nativeReader: nativeReader.diagnostics(),
      driverCompatibility, webview,
      capabilities: { browserName: driver.capabilities?.browserName, browserVersion: driver.capabilities?.browserVersion },
      windowMeasurements: driver.windowMeasurements,
      scenario: scenarioResult,
    };
    await writeFile(join(run.root, "result.json"), `${JSON.stringify(result, null, 2)}\n`, { flag: "wx" });
    console.log(JSON.stringify({ ready: true, directory: run.root, processId: app.pid, executableSha256: executable.sha256 }));
    if (options.hold) {
      const holdDeadline = Date.now() + 25 * 60_000;
      while (!interruption && !closed && Date.now() < holdDeadline) await delay(100);
    }
    return result;
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    process.removeListener("SIGINT", onInterrupt);
    process.removeListener("SIGTERM", onInterrupt);
    let cleanupError;
    let driverExit = primaryError?.driverExitObservation ?? null;
    let nativeReaderExit = primaryError?.reader ? primaryError.childExitObservation ?? null : null;
    if (hasProcessInventory && !closed) {
      try {
        const latest = await verifyOwnedWebView2(app.pid, run.debugPort, join(run.root, "webview"), environment, expectedProcess);
        await recordProcessProof(latest, "cleanup-refresh");
      } catch (error) { cleanupError = error; }
    }
    try { nativeReaderExit = await nativeReader?.close() ?? nativeReaderExit; }
    catch (error) { cleanupError = error; nativeReaderExit = error.childExitObservation ?? null; }
    try { driverExit = await driver?.close() ?? driverExit; }
    catch (error) { cleanupError = error; driverExit = error.childExitObservation ?? null; }
    try {
      await writeFile(join(run.root, "acceptance-child-exit-observation.json"), JSON.stringify({
        schemaVersion: "scr.tauri-ui-child-exit-observation/v1", runId: run.runId, observedAt: new Date().toISOString(),
        driver: driverExit, nativeReader: nativeReaderExit, nativeReaderState: nativeReader?.diagnostics() ?? primaryError?.reader ?? null,
      }, null, 2) + "\n", { flag: "wx" });
    } catch (error) { cleanupError ??= error; }
    if (app !== undefined && !closed && !childError) {
      await requestAcceptanceStop(run).catch((error) => { cleanupError = error; });
      const exitDeadline = Date.now() + 15_000;
      while (!closed && Date.now() < exitDeadline) await delay(100);
      if (!closed && app.exitCode === null && app.signalCode === null) {
        app.kill(); // Only the child handle created by this invocation.
        const forceDeadline = Date.now() + 5000;
        while (!closed && Date.now() < forceDeadline) await delay(100);
      }
    }
    if (app === undefined || childError) closed = true;
    let exitProof = !spawned ? { exited: true, reason: "not-spawned" } : { exited: false, reason: "inventory-unavailable" };
    if (spawned && hasProcessInventory) {
      try { exitProof = await waitForOwnedProcessesExit(ownedProcesses, environment); }
      catch (error) { cleanupError ??= error; exitProof = { exited: false, reason: "exit-observation-failed" }; }
    }
    try {
      await writeFile(join(run.root, "process-exit-observation.json"), JSON.stringify({
        schemaVersion: "scr.tauri-ui-process-exit-observation/v1", runId: run.runId, observedAt: new Date().toISOString(),
        childExitObservation: "acceptance-child-exit-observation.json",
        spawned, closed, hasProcessInventory, knownProcesses: ownedProcesses, processProofRecords: [...processProofRecords], exitProof,
        errors: {
          primary: primaryError === undefined ? null : primaryError instanceof Error ? primaryError.message : String(primaryError),
          cleanup: cleanupError === undefined ? null : cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
        },
      }, null, 2) + "\n", { flag: "wx" });
    } catch (error) { cleanupError ??= error; }
    if (cleanupError || !closed || exitProof.exited !== true) {
      // Leave the owned directory intact; never kill a process by name or erase a live profile.
      console.error(`Acceptance process cleanup could not be verified; retained evidence at ${run.root}.`);
      process.exitCode = 1;
      cleanupError ??= new Error("Acceptance process cleanup was not verified.");
      app?.unref();
    } else {
      await cleanupAcceptanceStorage(run, { processExited: true });
    }
    if (cleanupError) {
      const originalFailure = primaryError instanceof Error ? ` Original failure: ${primaryError.message}` : "";
      throw new Error(`Acceptance shutdown did not complete cleanly; inspect its owned evidence directory.${originalFailure}`, {
        cause: primaryError ?? cleanupError,
      });
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await runAcceptance(parseArguments(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Tauri UI acceptance failed.");
    process.exitCode = 1;
  }
}
