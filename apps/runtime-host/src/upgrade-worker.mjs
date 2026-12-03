// Local entry point. Remote maintenance tools never accept arguments for this worker.
import { createHash } from "node:crypto";
import { open, rename } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { MaintenanceError, MaintenanceJournal } from "@sovereign/update-core";
import { readUpgradeHostConfig } from "./upgrade-host-config.ts";
import { verifyUpgradeHostCurrentUser } from "./upgrade-host-current-user.ts";
import { parseUpgradeWorkerPlan, readPinnedUpgradeJson, sameUpgradePath } from "./upgrade-worker-plan.ts";
import { imageFile } from "./upgrade-image.mjs";
import { captureProcessIdentity } from "./upgrade-windows-process.mjs";
import { maintenanceTaskStatus } from "./upgrade-scheduler.mjs";
import { createUpgradeWorkerClient } from "./upgrade-worker-client.mjs";
import { createWindowsUpgradeEffects } from "./upgrade-windows-effects.mjs";
import { runMaintenanceWorkflow } from "./upgrade-workflow.mjs";

async function main() {
  const args=process.argv.slice(2);
  if(args.length!==7||args[0]!=="--state-directory"||args[2]!=="--config-sha256"||args[4]!=="--worker-plan-sha256"||args[6]!=="--apply"){
    throw new MaintenanceError("INVALID_WORKER_ARGUMENTS","Use the fixed current-user Scheduler action for this prepared upgrade.");
  }
  const stateDirectory=args[1],configSha=args[3],planSha=args[5];
  const ownerId=await verifyUpgradeHostCurrentUser(stateDirectory);
  const config=await readUpgradeHostConfig(stateDirectory,configSha,ownerId);
  const plan=parseUpgradeWorkerPlan(await readPinnedUpgradeJson(join(stateDirectory,"worker-plan.json"),planSha),config.manifest,stateDirectory);
  const receipt=await readPinnedUpgradeJson(join(stateDirectory,"worker-task-receipt.json"),null,65536);
  if(receipt.role!=="worker"||receipt.taskName!=="SovereignMaintenanceWorker-"+config.manifest.transactionId||receipt.ownerId!==ownerId||
    receipt.pins?.configSha256!==configSha||receipt.pins?.workerPlanSha256!==planSha||
    !sameUpgradePath(receipt.pins?.stateDirectory??"",stateDirectory)||
    (await imageFile(process.argv[1]))?.sha256!==receipt.pins?.workerBundleSha256||
    (await imageFile(receipt.actionLauncherPath))?.sha256!==receipt.actionLauncherSha256)throw new MaintenanceError("WORKER_SCOPE_MISMATCH","The worker launch does not match its prepared task and bytes.");
  const self=await captureProcessIdentity(process.pid),parent=await captureProcessIdentity(self.parentProcessId);
  if(parent===null||!sameUpgradePath(parent.executable,receipt.actionLauncherPath)||parent.sessionId!==self.sessionId||self.sessionId!==plan.original.root.sessionId)throw new MaintenanceError("SCHEDULER_REQUIRED","The fixed maintenance launcher must own this worker.");
  const task=maintenanceTaskStatus(receipt);
  if(task.state!=="Running")throw new MaintenanceError("SCHEDULER_REQUIRED","The fixed task is not running.");
  const journal=await MaintenanceJournal.open(join(stateDirectory,"worker-journal"),config.manifest,ownerId);
  try{
    const api=createUpgradeWorkerClient({stateDirectory,config});
    const effects=await createWindowsUpgradeEffects({stateDirectory,config,plan,journal,api});
    const result=await runMaintenanceWorkflow({manifest:config.manifest,journal,api,effects,delay});
    if(result.outcome==="prepared")return; // An automatic pre-activation trigger owns no effects.
    const report={schemaVersion:"scr.upgrade-worker-result/v1",transactionId:plan.transactionId,processId:process.pid,completedAt:new Date().toISOString(),...result,
      actualChatContinuityValidated:false};
    // The final receipt is diagnostic; losing diagnostic storage never undoes a verified recovery.
    try{
      const temporary=join(stateDirectory,"worker-result."+process.pid+".tmp"),file=await open(temporary,"wx",0o600);
      try{await file.writeFile(JSON.stringify(report,null,2)+"\n");await file.sync();}finally{await file.close();}
      await rename(temporary,join(stateDirectory,"worker-result.json"));
    }catch{/* The launcher's bounded log is a second local diagnostic sink. */}
    if(result.outcome!=="recovery-blocked")await effects.cleanup();
    else process.exitCode=1;
    process.stdout.write(JSON.stringify(report)+"\n");
  }finally{await journal.close();}
}
void main().catch(error=>{
  const code=typeof error?.code==="string"&&/^[A-Z][A-Z0-9_]{1,79}$/u.test(error.code)?error.code:"WORKER_FAILED";
  process.stderr.write("Sovereign maintenance worker failed: "+code+"\n");process.exitCode=1;
});
