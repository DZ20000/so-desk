import { join } from "node:path";
import { MaintenanceError } from "@sovereign/update-core";
import { readPinnedUpgradeJson, sameUpgradePath, parseUpgradeProcessIdentity } from "./upgrade-worker-plan.ts";
import { captureProcessIdentity } from "./upgrade-windows-process.mjs";

const METHODS = new Set(["status", "progress", "abort", "release-connection", "recover-connection"]);
export function createUpgradeWorkerClient({ stateDirectory, config }) {
  let identity = null;
  async function ready() {
    const value = await readPinnedUpgradeJson(join(stateDirectory, "ready.json"), null, 65536);
    if (value?.schemaVersion !== "scr.upgrade-host-ready/v1" || value.transactionId !== config.manifest.transactionId ||
        !Number.isSafeInteger(value.processId) || typeof value.hostInstanceId !== "string") throw new MaintenanceError("HOST_IDENTITY_CHANGED", "The prepared maintenance endpoint has another identity.");
    let url;
    try { url = new URL(value.workerEndpoint); } catch { throw new MaintenanceError("HOST_IDENTITY_CHANGED", "The prepared maintenance endpoint is invalid."); }
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.pathname !== "/worker" || url.search || url.hash || url.username || url.password) {
      throw new MaintenanceError("HOST_IDENTITY_CHANGED", "A worker may contact only its fixed local maintenance endpoint.");
    }
    if (identity === null || identity.processId !== value.processId || identity.hostInstanceId !== value.hostInstanceId) {
      const recorded = parseUpgradeProcessIdentity(value.processIdentity);
      const actual = await captureProcessIdentity(value.processId);
      if (recorded.pid !== value.processId || actual === null || actual.pid !== recorded.pid || actual.createdAt !== recorded.createdAt ||
          actual.sessionId !== recorded.sessionId || actual.parentProcessId !== recorded.parentProcessId ||
          !sameUpgradePath(actual.executable, recorded.executable) || !sameUpgradePath(actual.executable, join(stateDirectory, "runner", "node.exe"))) throw new MaintenanceError("HOST_IDENTITY_CHANGED", "The maintenance host is not this transaction's pinned runner.");
      identity = { ...value, process: actual };
    }
    return { endpoint: url.toString(), value };
  }
  async function call(method, input) {
    if (!METHODS.has(method)) throw new MaintenanceError("INVALID_WORKER_METHOD", "Only fixed transaction operations are available.");
    try {
      const { endpoint, value } = await ready();
      const response = await fetch(endpoint, { method: "POST", headers: { Authorization: "Bearer " + config.workerBearerToken, "Content-Type": "application/json" },
        body: JSON.stringify({ method, input }), signal: AbortSignal.timeout(10000) });
      const bytes = await response.text();
      if (bytes.length > 65536) throw new MaintenanceError("HOST_INVALID_RESPONSE", "The maintenance response exceeds its bound.");
      const result = JSON.parse(bytes);
      if (!response.ok) {
        const code = result?.error?.code;
        throw new MaintenanceError(typeof code === "string" && /^[A-Z][A-Z0-9_]{1,79}$/u.test(code) ? code : "MAINTENANCE_FAILED", "The fixed maintenance operation did not complete.");
      }
      if (result.transactionId !== config.manifest.transactionId || result.hostInstanceId !== value.hostInstanceId || result.processId !== value.processId) {
        throw new MaintenanceError("HOST_IDENTITY_CHANGED", "The maintenance response does not belong to the observed host.");
      }
      return result;
    } catch (error) {
      if (error instanceof MaintenanceError) throw error;
      throw new MaintenanceError("MAINTENANCE_HOST_UNAVAILABLE", "The independent maintenance host is unavailable; fixed local recovery is required.");
    }
  }
  return {
    status: () => call("status", { transactionId: config.manifest.transactionId }),
    progress: input => call("progress", input),
    abort: input => call("abort", input),
    releaseConnection: input => call("release-connection", input),
    recoverConnection: input => call("recover-connection", input),
    observedHost: () => identity?.process ?? null,
  };
}
