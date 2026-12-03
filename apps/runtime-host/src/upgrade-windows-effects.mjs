import { mkdir, open, rename } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { MaintenanceError } from "@sovereign/update-core";
import { readMaintenanceOwner, writeMaintenanceMainHandoff } from "@sovereign/control-plane";
import { acquireMaintenanceOwnership, recoverMaintenanceOwnership, releaseMaintenanceOwnership } from "./upgrade-host-owner.ts";
import { readPinnedUpgradeJson, sameUpgradePath, parseUpgradeProcessIdentity } from "./upgrade-worker-plan.ts";
import { createImageTransaction, imageFile, imagePin, imageShellPath, parseImagePlan } from "./upgrade-image.mjs";
import { replaceImageFile, moveImageFile } from "./upgrade-win32-files.mjs";
import { captureProcessIdentity, captureProcessTree, observeProcessExit, stopExactProcessTree, readOwnedLaunch, launchPinnedImage } from "./upgrade-windows-process.mjs";
import { verifyOwnedUpgradeMain, maintenanceConnectionIntent } from "./upgrade-health.mjs";
import { maintenanceTaskStatus, closeMaintenanceHostTask, removeMaintenanceTask } from "./upgrade-scheduler.mjs";
import { watchdogOperation } from "./upgrade-watchdog.mjs";
import { ownedProcessStillMatches } from "./upgrade-stop-tree.mjs";
import { verifyUpgradeConnectionHandoff } from "./upgrade-connection-handoff.mjs";
import { notifyMaintenanceFailure } from "./upgrade-failure-notification.mjs";

function failure(code) { throw new MaintenanceError(code, "The fixed Windows upgrade effect could not be verified."); }
function sameIdentity(a, b) {
  return a !== null && a.pid === b.pid && a.createdAt === b.createdAt && a.sessionId === b.sessionId &&
    a.parentProcessId === b.parentProcessId && sameUpgradePath(a.executable, b.executable);
}
async function publish(path, value) {
  const temporary = path + "." + randomUUID() + ".tmp";
  const file = await open(temporary, "wx", 0o600);
  try { await file.writeFile(JSON.stringify(value) + "\n"); await file.sync(); } finally { await file.close(); }
  await rename(temporary, path);
}
export async function createWindowsUpgradeEffects({ stateDirectory, config, plan, journal, api }) {
  if(process.platform!=="win32")failure("WINDOWS_REQUIRED");
  if(config.manifest.schemaVersion!=="scr.maintenance-manifest/v2"||plan.schemaVersion!=="scr.upgrade-worker-plan/v2")failure("LEGACY_TRANSACTION_READ_ONLY");
  const imagePlan=parseImagePlan(plan.imagePlan);
  if(imagePlan.schemaVersion!=="scr.fixed-maintenance-image/v2")failure("WORKER_IMAGE_PIN_MISMATCH");
  if(imagePlan.transactionId!==config.manifest.transactionId ||
    imagePin(imagePlan.original).manifestSha256!==config.manifest.original.manifestSha256 ||
    imagePin(imagePlan.candidate).manifestSha256!==config.manifest.candidate.manifestSha256 ||
    imagePin(imagePlan.rollback).manifestSha256!==config.manifest.rollback.manifestSha256)failure("WORKER_IMAGE_PIN_MISMATCH");
  if(!sameUpgradePath(plan.original.root.executable,join(plan.installRoot,imageShellPath(imagePlan.original))))failure("WORKER_IMAGE_SHELL_MISMATCH");
  const receipt=plan.hostTaskReceipt;
  if(receipt?.schemaVersion!=="scr.maintenance-task-receipt/v1"||receipt.role!=="host"||
    receipt.taskName!=="SovereignMaintenanceHost-"+plan.transactionId||receipt.ownerId!==config.manifest.ownerId||
    receipt.pins?.transactionId!==plan.transactionId||!sameUpgradePath(receipt.pins?.stateDirectory??"",stateDirectory))failure("INVALID_HOST_TASK_RECEIPT");
  await mkdir(join(stateDirectory,"launches"),{recursive:true,mode:0o700});
  let forwardCheck=null;
  const record=async(name,data)=>{if(forwardCheck!==null && name==="replace-intent")await forwardCheck();return journal.append({schemaVersion:"scr.upgrade-worker-event/v1",name,at:new Date().toISOString(),data});};
  const image=createImageTransaction({installRoot:plan.installRoot,stateDirectory,plan:imagePlan,atomicReplace:replaceImageFile,moveFile:moveImageFile,record});
  const scope=role=>({executable:join(plan.installRoot,imageShellPath(imagePlan[role])),
    sha256:imagePlan[role].files.find(file=>file.path===imageShellPath(imagePlan[role])).sha256,
    transactionId:plan.transactionId,role,userDataPath:plan.userDataPath,receiptDirectory:join(stateDirectory,"launches")});
  async function stopObservedIdentity(expected) {
    const current=await captureProcessIdentity(expected.pid);
    if(!ownedProcessStillMatches(expected,current,sameIdentity))return {originalInstanceExited:true};
    return stopExactProcessTree({root:expected,knownDescendants:[],timeoutMs:15000});
  }
  async function assertMainExited(root, known=[]) {
    if((await observeProcessExit([root,...known])).some(exited=>!exited))failure("OWNER_RETIREMENT_REQUIRED");
  }
  async function requestRecoveryExit(launched,role,known) {
    const worker=await readPinnedUpgradeJson(join(stateDirectory,"worker-task-receipt.json"),null,65536);
    if(worker.role!=="worker"||worker.taskName!=="SovereignMaintenanceWorker-"+plan.transactionId||worker.ownerId!==config.manifest.ownerId)failure("INVALID_WORKER_TASK_RECEIPT");
    await publish(join(stateDirectory,"recovery-request.json"),{schemaVersion:"scr.maintenance-recovery-request/v1",
      transactionId:plan.transactionId,generation:plan.owner.generation,role,main:launched.process,
      configSha256:worker.pins.configSha256,workerPlanSha256:worker.pins.workerPlanSha256});
    const deadline=Date.now()+120000;
    while((await observeProcessExit([launched.process,...known])).some(exited=>!exited)){
      if(Date.now()>=deadline)failure("RECOVERY_RETIREMENT_TIMEOUT");
      await delay(500);
    }
  }
  async function stopKnownMain(mode) {
    // Offline replacement cannot retire a live business owner, including during recovery.
    // The native supervisor must complete its resource-safe retirement first.
    await assertMainExited(plan.original.root,plan.original.descendants);
    for(const role of ["original","candidate","rollback"]){
      const launched=await readOwnedLaunch(scope(role));
      if(launched===null)continue;
      let known=[];
      try{
        const evidence=await readPinnedUpgradeJson(join(stateDirectory,role+"-processes.json"),null,65536);
        if(evidence.transactionId!==plan.transactionId||!sameIdentity(evidence.root,launched.process))failure("PROCESS_EVIDENCE_SCOPE_MISMATCH");
        known=evidence.knownDescendants;
        if(!Array.isArray(known)||known.length>127)failure("INVALID_PROCESS_EVIDENCE");
      }catch(error){if(error.code!=="ENOENT")throw error;}
      if(mode==="recover" && (await observeProcessExit([launched.process,...known])).some(exited=>!exited))await requestRecoveryExit(launched,role,known);
      else await assertMainExited(launched.process,known);
    }
  }
  async function rememberTree(shell,role) {
    const tree=await captureProcessTree(shell);
    await publish(join(stateDirectory,role+"-processes.json"),{schemaVersion:"scr.owned-main-tree/v1",transactionId:plan.transactionId,...tree});
  }
  async function holdOwner(action) {
    if (action !== "begin") return recoverMaintenanceOwnership(plan.userDataPath,plan.owner);
    const resumeTunnel=await verifyUpgradeConnectionHandoff({plan,config,captureIdentity:captureProcessIdentity,
      imageFile,readSettings:readPinnedUpgradeJson});
    await acquireMaintenanceOwnership(plan.userDataPath,plan.owner);
    if(!await writeMaintenanceMainHandoff(plan.userDataPath,plan.owner,resumeTunnel))failure("CONNECTION_HANDOFF_UNVERIFIED");
  }
  async function releaseOwner() {
    const current=await readMaintenanceOwner(plan.userDataPath);
    if(current.kind==="missing")return; // A preflight failure never acquired ownership.
    if(current.kind==="released" && current.owner.transactionId!==plan.transactionId)return;
    await releaseMaintenanceOwnership(plan.userDataPath,plan.owner);
  }
  async function closeMaintenanceHost() {
    // A task's stopped state alone is not process-exit evidence.
    let owned=api.observedHost();
    if(owned===null){
      let ready;
      try { ready=await readPinnedUpgradeJson(join(stateDirectory,"ready.json"),null,65536); }
      catch(error) { if(error.code!=="ENOENT")throw error; }
      if(ready!==undefined) {
        if(ready.transactionId!==plan.transactionId)failure("HOST_IDENTITY_CHANGED");
        owned=parseUpgradeProcessIdentity(ready.processIdentity);
        if(owned.pid!==ready.processId || typeof ready.hostInstanceId!=="string" || !sameUpgradePath(owned.executable,join(stateDirectory,"runner","node.exe")))failure("HOST_IDENTITY_CHANGED");
      }
      // A missing startup receipt permits only the pinned task's Job to be closed.
      // A reused PID is never a new process authority.
    }
    let tree=null;
    if(owned!==null && sameIdentity(await captureProcessIdentity(owned.pid),owned)) tree=await captureProcessTree(owned);
    const observed=tree===null?(owned===null?[]:[owned]):[tree.root,...tree.knownDescendants];
    closeMaintenanceHostTask(receipt);
    // The launcher closes its KILL_ON_JOB_CLOSE Job. Observe the captured identities;
    // recapturing and stopping that tree again races the Job's own termination.
    const deadline=Date.now()+15000;
    for(;;){
      const task=maintenanceTaskStatus(receipt);
      const alive=(await Promise.all(observed.map(async expected=>
        ownedProcessStillMatches(expected,await captureProcessIdentity(expected.pid),sameIdentity)))).some(Boolean);
      if(task.absent===true && !alive)break;
      if(Date.now()>=deadline)failure(task.absent===true?"MAINTENANCE_HOST_EXIT_UNCONFIRMED":"MAINTENANCE_TASK_EXIT_UNCONFIRMED");
      await delay(200);
    }
  }
  const effects={
    prepareImage:()=>image.prepare(),
    async preflight(){
      // Run the same native read paths while the real owner is still available.
      // Recovery's exit proof is independent of full path/session/tree capture.
      const tree=await captureProcessTree(plan.original.root);
      const expected=[plan.original.root,...plan.original.descendants];
      for(const process of [tree.root,...tree.knownDescendants])if(!expected.some(item=>sameIdentity(process,item)))failure("ORIGINAL_PROCESS_CHANGED");
      await observeProcessExit(expected);
      watchdogOperation(plan.watchdog,"check");
      if(plan.watchdog?.process)await captureProcessIdentity(plan.watchdog.process.pid);
    },
    verifyOriginal:()=>image.verifyOriginal(),
    verifyRollback:()=>image.verifyRollback(),
    verifyCandidate:()=>image.verifyCandidate(),
    hasProfileLaunch:async()=>await readOwnedLaunch(scope("candidate"))!==null || await readOwnedLaunch(scope("rollback"))!==null,
    restoreOriginal:()=>image.restoreOriginal(),
    restoreRollback:()=>image.restoreImage(),
    holdOwner,
    releaseOwner,
    async pauseWatchdog(){watchdogOperation(plan.watchdog,"pause");if(plan.watchdog?.process)await stopObservedIdentity(plan.watchdog.process);},
    async restoreWatchdog(){watchdogOperation(plan.watchdog,"restore");},
    async assertOriginal(){if(!sameIdentity(await captureProcessIdentity(plan.original.root.pid),plan.original.root))failure("ORIGINAL_PROCESS_CHANGED");await image.verifyOriginal();},
    assertOriginalServing:()=>verifyOwnedUpgradeMain({plan,stateDirectory,shell:plan.original.root,stage:"original",deadline:Date.now()+15000}),
    stopKnownMain,
    async installCandidate(checkAction){forwardCheck=checkAction;try{return await image.switchImage();}finally{forwardCheck=null;}},
    async startImage(role){
      if(role==="rollback" && await maintenanceConnectionIntent(plan.userDataPath)==="stopped")failure("ROLLBACK_OFFLINE_LAUNCH_UNAVAILABLE");
      return launchPinnedImage(scope(role));
    },
    async verifyMain(stage,shell,deadline,checkAction){
      const result=await verifyOwnedUpgradeMain({plan,stateDirectory,shell,stage,deadline,requiresExternalConnection:config.connector!==null,...(checkAction?{checkAction}:{})});
      await rememberTree(shell,stage==="rollback"?"rollback":stage==="original"?"original":"candidate");
      return result;
    },
    connectionIntent:()=>maintenanceConnectionIntent(plan.userDataPath),
    async waitConfirmation(shell,deadline){
      while(Date.now()<deadline){
        if(await maintenanceConnectionIntent(plan.userDataPath)==="stopped")return {connectionIntent:"stopped"};
        try{
          const confirmation=await readPinnedUpgradeJson(join(stateDirectory,"confirmation.json"),null,16384);
          if(confirmation.schemaVersion!=="scr.upgrade-confirmation/v1"||confirmation.transactionId!==plan.transactionId||
            confirmation.generation!==plan.owner.generation||confirmation.candidateManifestSha256!==config.manifest.candidate.manifestSha256||
            !sameIdentity(confirmation.main,shell)||confirmation.normalMcpValidated!==true||confirmation.nativeUiValidated!==true||
            !Number.isFinite(Date.parse(confirmation.observedAt))||Date.parse(confirmation.observedAt)<Date.parse(shell.createdAt)||
            Date.parse(confirmation.observedAt)>Date.now()+2000)failure("INVALID_CONFIRMATION");
          return {connectionIntent:"resume",observedAt:confirmation.observedAt};
        }catch(error){if(error.code!=="ENOENT")throw error;}
        await delay(500);
      }
      failure("CONFIRMATION_TIMEOUT");
    },
    async reportRecoveryFailure(detail){
      try { await publish(join(stateDirectory,"worker-failure.json"),{schemaVersion:"scr.maintenance-failure/v1",transactionId:plan.transactionId,
        observedAt:new Date().toISOString(),...detail}); }
      finally { notifyMaintenanceFailure(); }
    },
    async suspendRecovery(){
      const own=await readPinnedUpgradeJson(join(stateDirectory,"worker-task-receipt.json"),null,65536);
      if(own.role!=="worker"||own.taskName!=="SovereignMaintenanceWorker-"+plan.transactionId||own.ownerId!==config.manifest.ownerId)failure("INVALID_WORKER_TASK_RECEIPT");
      removeMaintenanceTask(own); // Remove only the repeating worker trigger, never the owned status/connector host.
    },
    async emergencyRestore(){
      const crossedStop=journal.events.some(event=>event?.schemaVersion==="scr.upgrade-worker-event/v1"&&event.name==="stop-intent");
      if(!crossedStop) {
        const retirementStarted=journal.events.some(event=>event?.name==="retirement-waiting");
        // Losing the host reply does not require repeating full identity capture.
        // Only proven native exit permits relaunch; a live owner is retained.
        if(retirementStarted)await assertMainExited(plan.original.root,plan.original.descendants);
        const verifiedRelease=await image.verifyOriginal();
        await closeMaintenanceHost();
        await releaseOwner();
        if(retirementStarted && await maintenanceConnectionIntent(plan.userDataPath)!=="stopped"){
          const main=await effects.startImage("original");
          await effects.verifyMain("original",main,Date.now()+120000);
        }
        await effects.restoreWatchdog();
        return {outcome:"aborted",verifiedRelease,originalRuntimeRestarted:retirementStarted,recoveredWithoutHostJournal:true};
      }
      const owner=await readMaintenanceOwner(plan.userDataPath);
      if(owner.kind==="invalid"||(owner.kind!=="missing"&&owner.owner.transactionId!==plan.transactionId))failure("OWNER_MISMATCH");
      if(owner.kind==="released")await recoverMaintenanceOwnership(plan.userDataPath,plan.owner);
      await stopKnownMain("recover");
      await closeMaintenanceHost();
      const selected=[...journal.events].reverse().find(event=>event?.name==="recovery-image-selected")?.data;
      const originalSelected=selected?.role==="original" && selected.candidateStartAuthorized===false &&
        !journal.events.some(event=>["candidate-launch-intent","candidate-launched","rollback-launch-intent","rollback-launched"].includes(event?.name));
      if(originalSelected && await effects.hasProfileLaunch())failure("RECOVERY_IMAGE_CONFLICT");
      const role=originalSelected?"original":"rollback";
      const verifiedRelease=role==="original"?await image.restoreOriginal():await image.restoreImage();
      await releaseOwner();
      if(await maintenanceConnectionIntent(plan.userDataPath)==="stopped"){
        await effects.restoreWatchdog();
        return {outcome:"restored-stopped",recoveryImage:role,verifiedRelease,runtimeStarted:false,watchdogRestored:true,recoveredWithoutHostJournal:true};
      }
      if(role==="rollback"){
        try { await record("rollback-launch-intent",{rollback:config.manifest.rollback}); }
        catch { /* The compatible image is safe even when diagnostic storage is unavailable. */ }
      }
      const main=await effects.startImage(role);
      await effects.verifyMain(role,main,Date.now()+120000);
      await effects.restoreWatchdog();
      return {outcome:role==="original"?"restored-original":"rolled-back",recoveryImage:role,verifiedRelease,recoveredWithoutHostJournal:true};
    },
    async cleanup(){
      await closeMaintenanceHost();
      const own=await readPinnedUpgradeJson(join(stateDirectory,"worker-task-receipt.json"),null,65536);
      if(own.taskName!=="SovereignMaintenanceWorker-"+plan.transactionId||own.ownerId!==config.manifest.ownerId||own.role!=="worker")failure("INVALID_WORKER_TASK_RECEIPT");
      removeMaintenanceTask(own); // Unregister this fixed task; do not terminate the executing worker.
    },
  };
  return effects;
}
