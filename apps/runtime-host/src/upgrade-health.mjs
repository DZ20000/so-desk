import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { MaintenanceError } from "@sovereign/update-core";
import { readMaintenanceMainIntent } from "@sovereign/control-plane";
import { readPinnedUpgradeJson, sameUpgradePath } from "./upgrade-worker-plan.ts";
import { captureProcessIdentity, captureProcessTree } from "./upgrade-windows-process.mjs";
import { windowsPowerShellEnvironment } from "./windows-powershell-environment.mjs";

function fail(code) { throw new MaintenanceError(code, "The candidate runtime has not met the fixed process and health checks."); }
function sameIdentity(a, b) {
  return a !== null && a.pid === b.pid && a.createdAt === b.createdAt && a.sessionId === b.sessionId &&
    a.parentProcessId === b.parentProcessId && sameUpgradePath(a.executable, b.executable);
}
function listeners(pids) {
  const values = [...new Set(pids)];
  if (values.length < 1 || values.length > 64 || values.some(pid => !Number.isSafeInteger(pid) || pid < 1)) fail("INVALID_HEALTH_PROCESS");
  const script = "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$ids=@(" + values.join(",") + ");" +
    "$rows=@(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object {$_.LocalAddress -eq '127.0.0.1' -and $_.OwningProcess -in $ids} | Select-Object LocalPort,OwningProcess);" +
    "ConvertTo-Json -InputObject $rows -Compress";
  const result = spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { env: windowsPowerShellEnvironment(), windowsHide: true, encoding: "utf8", timeout: 10000, maxBuffer: 16384 });
  if (result.status !== 0 || result.error) fail("HEALTH_LISTENER_UNAVAILABLE");
  let rows; try { rows = JSON.parse(result.stdout); } catch { fail("HEALTH_LISTENER_INVALID"); }
  if (!Array.isArray(rows) || rows.length > 64) fail("HEALTH_LISTENER_INVALID");
  return rows;
}
async function health(endpoint, expected) {
  const url = new URL(endpoint);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.username || url.password || url.search || url.hash || url.pathname !== "/mcp") fail("HEALTH_ENDPOINT_INVALID");
  const response = await fetch(url.origin + "/healthz", { signal: AbortSignal.timeout(3000) });
  if (!response.ok) return false;
  const bytes = await response.text(); if (bytes.length > 65536) fail("HEALTH_RESPONSE_INVALID");
  const value = JSON.parse(bytes);
  return value.status === "ok" && value.transport === "streamable-http" && value.runtimeVersion === expected.runtimeVersion &&
    value.toolCount === expected.toolCount && value.manifestDigest === expected.manifestDigest;
}
export async function maintenanceConnectionIntent(userDataPath) {
  const value = await readMaintenanceMainIntent(userDataPath);
  if (value.kind === "invalid") fail("MAIN_INTENT_INVALID");
  return value.kind === "stopped" ? "stopped" : "resume";
}
/** A status file is evidence only: its PID, ancestry, exact executable, listener owner and HTTP pins are verified independently. */
export async function verifyOwnedUpgradeMain({ plan, stateDirectory, shell, stage, deadline, requiresExternalConnection = true, checkAction = async () => {} }) {
  if (!["candidate-local", "candidate-connected", "original", "rollback"].includes(stage)) fail("INVALID_HEALTH_STAGE");
  const expected = stage === "original" ? plan.originalHealth : stage === "rollback" ? plan.rollbackHealth : plan.candidateHealth;
  if (!expected) fail("INVALID_HEALTH_PIN");
  let lastFailure = "HEALTH_NOT_READY";
  while (Date.now() < deadline) {
    await checkAction();
    const current = await captureProcessIdentity(shell.pid);
    if (!sameIdentity(current, shell)) fail(current === null ? "OWNED_MAIN_EXITED" : "PROCESS_IDENTITY_CHANGED");
    try {
      const tree = await captureProcessTree(shell);
      const hosts = tree.knownDescendants.filter(item => sameUpgradePath(item.executable, join(plan.installRoot, "node", "node.exe")));
      if (hosts.length < 1) { await delay(500); continue; }
      const rows = listeners(hosts.map(item => item.pid));
      if (stage === "original" || stage === "rollback") {
        for (const row of rows) {
          const host = hosts.find(item => item.pid === row.OwningProcess);
          const endpoint = "http://127.0.0.1:" + row.LocalPort + "/mcp";
          if (await health(endpoint, expected)) {
            if (!sameIdentity(await captureProcessIdentity(host.pid), host) || !sameIdentity(await captureProcessIdentity(shell.pid), shell)) fail("PROCESS_IDENTITY_CHANGED");
            return { shell, host, endpoint, health: expected, connectionIntent: await maintenanceConnectionIntent(plan.userDataPath),
              source: "owned-loopback-health", externalConnectionValidated: false };
          }
        }
      } else {
        const receipt = await readPinnedUpgradeJson(join(stateDirectory, "main-ready.json"), null, 16384);
        const host = hosts.find(item => item.pid === receipt.processId);
        if (receipt.schemaVersion !== "scr.maintenance-main-ready/v1" || receipt.transactionId !== plan.transactionId ||
            receipt.generation !== plan.owner.generation || !host || !Number.isFinite(Date.parse(receipt.observedAt)) ||
            Date.parse(receipt.observedAt) < Date.now() - 10_000 || Date.parse(receipt.observedAt) > Date.now() + 2000 ||
            !["resume", "stopped"].includes(receipt.connectionIntent)) { await delay(500); continue; }
        const endpoint = new URL(receipt.gatewayEndpoint);
        if (!rows.some(row => row.OwningProcess === host.pid && row.LocalPort === Number(endpoint.port))) fail("MAIN_LISTENER_OWNER_MISMATCH");
        if (!await health(endpoint.toString(), expected)) { await delay(500); continue; }
        const connectionIntent = await maintenanceConnectionIntent(plan.userDataPath);
        if (connectionIntent !== receipt.connectionIntent) { await delay(500); continue; }
        if (stage === "candidate-local" && receipt.maintenanceHeld !== true) fail("MAIN_RESUMED_BEFORE_RELEASE");
        if (stage === "candidate-connected" && (receipt.maintenanceHeld !== false ||
            (requiresExternalConnection && connectionIntent === "resume" && receipt.externalConnectionReady !== true))) { await delay(500); continue; }
        // Recheck the same host and shell after the network observation.
        if (!sameIdentity(await captureProcessIdentity(host.pid), host) || !sameIdentity(await captureProcessIdentity(shell.pid), shell)) fail("PROCESS_IDENTITY_CHANGED");
        return { shell, host, endpoint: endpoint.toString(), health: expected, connectionIntent,
          source: "owned-main-receipt-and-loopback", externalConnectionValidated: stage === "candidate-connected" && requiresExternalConnection && connectionIntent === "resume" };
      }
    } catch (error) {
      if (["PROCESS_IDENTITY_CHANGED", "MAIN_LISTENER_OWNER_MISMATCH", "MAIN_RESUMED_BEFORE_RELEASE", "MAIN_INTENT_INVALID"].includes(error?.code)) throw error;
      lastFailure = "HEALTH_NOT_READY";
    }
    await delay(500);
  }
  fail(lastFailure);
}
