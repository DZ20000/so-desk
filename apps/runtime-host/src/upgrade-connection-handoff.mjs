import { join } from "node:path";
import { MaintenanceError } from "@sovereign/update-core";
import { sameUpgradePath } from "./upgrade-worker-plan.ts";

function failure(code) { throw new MaintenanceError(code, "The original connection cannot be safely restored by this fixed rollback image."); }
function sameIdentity(a,b) {
  return a!==null && a.pid===b.pid && a.createdAt===b.createdAt && a.sessionId===b.sessionId &&
    a.parentProcessId===b.parentProcessId && sameUpgradePath(a.executable,b.executable);
}
/** Runs before ownership or process changes. A local plan cannot substitute another connector. */
export async function verifyUpgradeConnectionHandoff({plan,config,captureIdentity,imageFile,readSettings}) {
  if(plan.originalConnector===null)return false;
  const connector=config.connector;
  if(connector===null || !sameUpgradePath(plan.originalConnector.executable,connector.executablePath) ||
    !sameIdentity(await captureIdentity(plan.originalConnector.pid),plan.originalConnector) ||
    (await imageFile(connector.executablePath))?.sha256!==connector.trustedExecutableSha256)failure("ORIGINAL_CONNECTOR_CHANGED");
  const settings=await readSettings(join(plan.userDataPath,"settings.json"),plan.rollbackSettingsSha256,262144);
  // A legacy rollback host cannot consume scoped handoff evidence. Existing
  // startup policy must restore both its runtime and route; never edit that policy.
  if(settings?.autoStart!==true || settings?.secureTunnelAutoStart!==true)failure("MANUAL_CONNECTION_ROLLBACK_UNSUPPORTED");
  return true;
}
