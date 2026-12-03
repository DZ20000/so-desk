import { createHash } from "node:crypto";
import { lstat, open } from "node:fs/promises";
import { MaintenanceError } from "@sovereign/update-core";
import { readUpgradeHostConfig } from "./upgrade-host-config.js";
import { verifyUpgradeHostCurrentUser } from "./upgrade-host-current-user.js";
import { startUpgradeHostService } from "./upgrade-host-service.js";

async function main(): Promise<void> {
  const arguments_ = process.argv.slice(2);
  if (![4, 6].includes(arguments_.length) || arguments_[0] !== "--state-directory" || arguments_[2] !== "--config-sha256" ||
      (arguments_.length === 6 && arguments_[4] !== "--bundle-sha256")) {
    throw new MaintenanceError("INVALID_INPUT", "Use --state-directory and --config-sha256 for one locally prepared upgrade transaction.");
  }
  if (arguments_.length === 6) {
    const expected = arguments_[5]!, entry = process.argv[1]!;
    if (!/^[a-f0-9]{64}$/u.test(expected)) throw new MaintenanceError("INVALID_INPUT", "The scheduled host bundle digest is invalid.");
    const before = await lstat(entry);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > 32 * 1024 * 1024) throw new MaintenanceError("MANIFEST_MISMATCH", "The scheduled host bundle is not a fixed regular file.");
    const file = await open(entry, "r");
    try {
      const opened = await file.stat(), hash = createHash("sha256"), buffer = Buffer.alloc(128 * 1024);
      if (opened.ino !== before.ino || opened.dev !== before.dev || opened.size !== before.size) throw new MaintenanceError("MANIFEST_MISMATCH", "The scheduled host bundle changed.");
      let size = 0;
      for (;;) { const { bytesRead } = await file.read(buffer); if (bytesRead === 0) break; size += bytesRead; if (size > before.size) throw new MaintenanceError("MANIFEST_MISMATCH", "The scheduled host bundle changed."); hash.update(buffer.subarray(0, bytesRead)); }
      const after = await file.stat();
      if (size !== before.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs || hash.digest("hex") !== expected) throw new MaintenanceError("MANIFEST_MISMATCH", "The scheduled host bundle does not match its prepared digest.");
    } finally { await file.close(); }
  }
  const directory = arguments_[1]!, expectedSha256 = arguments_[3]!;
  const ownerId = await verifyUpgradeHostCurrentUser(directory);
  const config = await readUpgradeHostConfig(directory, expectedSha256, ownerId);
  const host = await startUpgradeHostService(directory, config, ownerId);
  let closing = false;
  const close = () => {
    if (closing) return; closing = true;
    void host.close().then(() => { process.exitCode = 0; }, () => { process.exitCode = 1; });
  };
  process.once("SIGTERM", close); process.once("SIGINT", close);
  process.stdout.write(JSON.stringify({ schemaVersion: "scr.upgrade-host-started/v1", transactionId: config.manifest.transactionId,
    hostInstanceId: host.transaction.hostInstanceId, processId: process.pid, endpoint: host.gateway.endpoint, chatContinuity: "not-yet-validated" }) + "\n");
}
void main().catch(error => {
  const code = error instanceof MaintenanceError ? error.code : "START_FAILED";
  process.stderr.write("Sovereign maintenance host failed: " + code + "\n");
  process.exitCode = 1;
});
