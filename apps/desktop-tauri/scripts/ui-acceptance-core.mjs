import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { containedPath, readFixture } from "./ui-acceptance-fixture.mjs";
import { connectMcp } from "./ui-acceptance-protocol.mjs";
import { assertActive, browser, requireValue, samePath, setWindowContentSize, testId, waitFor } from "./ui-acceptance-browser.mjs";
import { taskSelected, verifyConversationMessages, verifyTaskNavigation } from "./ui-acceptance-conversation.mjs";
import { verifyGeminiConfiguration } from "./ui-acceptance-connections.mjs";
import { setPreferences, verifyFullMatrix, verifyHighScale, verifyPendingApprovalNavigation, verifyScrollbars, verifySimpleMatrix } from "./ui-acceptance-matrix.mjs";
import { inspectOwnedPendingApproval } from "./ui-acceptance-approval.mjs";
import { verifyNativeClose, verifyNativeWindowControls } from "./ui-acceptance-window.mjs";
import { verifyUncertainSend } from "./ui-acceptance-uncertain.mjs";
import { createHeartbeatOrderFixture, startFrameObservation } from "./ui-acceptance-frame-observation.mjs";
import { verifyNativeReadingAndGrouping, verifySidebarDisclosureStability } from "./ui-acceptance-polish.mjs";
import { verifyActivityExperience } from "./ui-acceptance-activity.mjs";
import { verifyBatchTaskSend } from "./ui-acceptance-batch.mjs";
import { verifyTaskWindows } from "./ui-acceptance-task-windows.mjs";
import { verifyTaskOrganization } from "./ui-acceptance-task-organization.mjs";
export { prepare } from "./ui-acceptance-activity.mjs";
export { inspectOwnedPendingApproval } from "./ui-acceptance-approval.mjs";

/** Real IPC/MCP setup and persistence, then W3C pointer/key input. No UI mocks. */
export async function run({driver,directory,processId,processProof,refreshProcessProof,executable,environment,signal}) {
  assertActive(signal);
  requireValue(Number.isSafeInteger(processId)&&processId>0,"Acceptance requires the verified native process id.");
  const fixture=await readFixture(directory),ui=browser(driver,signal),checks={},artifacts=[];
  const wait=(read,description,timeoutMs)=>waitFor(read,description,timeoutMs,signal);
  const check=(name,condition)=>{checks[name]=condition===true;requireValue(checks[name],`Acceptance check failed: ${name}.`);};
  const capture=async(name,metadata={})=>{
    requireValue(/^[a-z0-9-]+\.png$/u.test(name),"Acceptance screenshot name is invalid.");
    const encoded=await driver.command("/screenshot");
    requireValue(typeof encoded==="string"&&encoded.length<=24*1024*1024,"Acceptance screenshot is invalid or too large.");
    const data=Buffer.from(encoded,"base64");
    requireValue(data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),"Acceptance screenshot was not PNG.");
    await writeFile(containedPath(directory,join(directory,name)),data,{flag:"wx"});artifacts.push({path:name,...metadata});
  };
  const context={driver,directory,ui,wait,check,capture,fixture,processId,processProof,refreshProcessProof,executable,environment,signal};
  let mcp=null,heartbeatTimer=null,heartbeatPending=null,heartbeatError=false,stage="initial-state";
  let frameObserver=null,frameObservation=null,heartbeatOrderFixture=null,heartbeatOrderCleanup=null;
  const stopHeartbeat=async()=>{if(heartbeatTimer!==null)clearInterval(heartbeatTimer);heartbeatTimer=null;await heartbeatPending?.catch(()=>undefined);};
  const stopFrames=async()=>{
    if(frameObserver===null||frameObservation!==null)return;
    frameObservation=await frameObserver.stop();
    await writeFile(containedPath(directory,join(directory,"frame-observation.json")),JSON.stringify(frameObservation,null,2)+"\n",{flag:"wx"});
    artifacts.push({path:"frame-observation.json",kind:"dom-frame-observation",nativePixelFlickerVerified:false});
  };
  const writeTransportEvidence=async(name,value)=>{
    await writeFile(containedPath(directory,join(directory,name)),JSON.stringify(value,null,2)+"\n",{flag:"wx"});
    artifacts.push({path:name,kind:"transport-failure-observation"});
  };
  const removeTransportObserver=driver.observeFirstTransportFailure?.(async({diagnostic,signal:probeSignal})=>{
    await writeTransportEvidence("transport-first-failure.json",{recordedAt:new Date().toISOString(),stage,diagnostic,initialProcessProof:processProof});
    const collect=async(name,read)=>{
      let observation;
      try { observation={completed:true,result:await read()}; }
      catch { observation={completed:false,reason:"probe-unavailable"}; }
      if(!probeSignal.aborted)await writeTransportEvidence(name,observation);
    };
    await Promise.allSettled([
      collect("transport-native-window.json",()=>driver.readNativeWindow()),
      collect("transport-driver-health.json",()=>driver.probeTransportStatus({signal:probeSignal})),
    ]);
  });
  try {
    requireValue(processProof&&typeof processProof==="object","Acceptance requires its initial native process proof.");
    await writeFile(containedPath(directory,join(directory,"initial-process-proof.json")),
      JSON.stringify({schemaVersion:"scr.tauri-ui-initial-process-proof/v1",recordedAt:new Date().toISOString(),processProof},null,2)+"\n",{flag:"wx"});
    artifacts.push({path:"initial-process-proof.json",kind:"initial-owned-process-identities"});
    check("native-page-identity",await ui.read("return !!window.__TAURI_INTERNALS__&&document.title.includes('Sovereign')&&!!$visible('[data-testid=app-root]');"));
    await wait(()=>ui.read("return document.querySelector('[data-testid=startup-state]')?.dataset.phase==='ready';"),"real V2 startup ready");
    frameObserver=await startFrameObservation(driver);
    if(await ui.read("return $visible('[data-testid=app-root]')?.dataset.uiMode==='simple';")){
      await ui.pointer(testId("exit-simple"));await wait(()=>ui.read("return $visible('[data-testid=app-root]')?.dataset.uiMode==='full';"),"Full mode initial entry");
    }
    await setWindowContentSize(driver,1360,860,signal);
    await setPreferences(context,{language:"en",theme:"light"});
    const state=await ui.control("state.get");
    check("isolated-running-workspace",state?.phase==="running"&&samePath(state.workspaceRoot,fixture.workspaceDirectory));
    const seeded=await ui.control("tasks.snapshot",{offset:0,limit:64});
    const seedTasks=seeded.projects.flatMap(project=>project.tasks);
    check("formal-stale-fixture-loaded",fixture.staleRunningTaskIds.every(id=>seedTasks.some(task=>task.id===id&&task.status==="running"&&task.agent.presence!=="online")));
    check("more-than-nine-attention-records",fixture.attentionTaskIds.length>9&&fixture.attentionTaskIds.every(id=>seedTasks.some(task=>task.id===id)));
    await mkdir(containedPath(directory,fixture.archiveProjectRoot),{recursive:false});
    await ui.control("permission.set",{profile:"workspace"});
    mcp=await connectMcp(await ui.control("connection.bundle"),signal);
    heartbeatOrderFixture=await createHeartbeatOrderFixture({mcp,workspaceDirectory:fixture.workspaceDirectory});
    const agentId="ui-acceptance-live-agent",agentName="Acceptance live Agent";
    const live=await mcp.tool("tasks.create",{
      projectRoot:fixture.workspaceDirectory,projectName:"Acceptance live project",title:"Acceptance live Agent task",category:"testing",status:"running",
      summary:"Verify task discovery, native input and the local message round trip.",currentStep:"Verify native UI behavior",progressCurrent:1,progressTotal:4,
      agentId,agentName,idempotencyKey:"ui-acceptance-live-task",steps:[
        {id:"connect",status:"succeeded",title:"Connect isolated fixture",updatedAt:new Date().toISOString()},
        {id:"interact",status:"running",title:"Verify actual native interactions",updatedAt:new Date().toISOString()},
        {id:"cleanup",status:"pending",title:"Remove owned temporary data",updatedAt:new Date().toISOString()},
      ],
    });
    check("live-task-created-through-mcp",typeof live?.id==="string"&&live.agent?.presence==="online");
    const heartbeat=(extra={})=>mcp.tool("tasks.heartbeat",{taskId:live.id,agentId,agentName,status:"running",...extra});
    heartbeatTimer=setInterval(()=>{if(heartbeatPending!==null)return;heartbeatPending=heartbeat().catch(()=>{heartbeatError=true;}).finally(()=>{heartbeatPending=null;});},5_000);heartbeatTimer.unref();
    for(let index=0;index<8;index+=1)await mcp.tool("tasks.message.send",{taskId:live.id,agentId,agentName,
      content:`Acceptance history fixture ${index+1}. `+"This is deterministic sample text for native scrolling and layout verification. It is not a model response to an operator instruction. ".repeat(3)});
    const homeEntry=`${testId("overview-live-tasks")} ${testId("task-entry")}[data-task-id="${live.id}"]`;
    stage="home-task-pointer";
    await ui.navigate("overview");await wait(()=>ui.element(homeEntry),"live Home entry");
    stage="stationary-status-and-list-observation";
    try {
      const stationary=await frameObserver.observeQuiet("overview",{signal,heartbeatFixture:heartbeatOrderFixture,
        readRuntimeState:()=>ui.control("state.get"),readTaskSnapshot:()=>ui.control("tasks.snapshot",{offset:0,limit:64})});
      await writeFile(containedPath(directory,join(directory,"stationary-observation.json")),JSON.stringify(stationary,null,2)+"\n",{flag:"wx"});
      artifacts.push({path:"stationary-observation.json",kind:"controlled-heartbeat-order"});
      check("stationary-state-and-list-stability",stationary.controlledHeartbeatOrder?.passed===true);
    } finally { heartbeatOrderCleanup=await heartbeatOrderFixture.finish(); }
    check("controlled-order-fixtures-finished",heartbeatOrderCleanup.complete);
    stage="home-task-pointer";
    check("home-live-priority",await ui.read("return $allVisible('[data-testid=overview-live-tasks] [data-testid=task-entry]')[0]?.dataset.taskId===arguments[0];",live.id));
    check("home-task-pointer-affordance",await ui.read("const e=$visible(arguments[0]);return !!e&&getComputedStyle(e).cursor==='pointer';",homeEntry));
    await ui.hover(homeEntry);await capture("home-live.png");await ui.pointer(homeEntry);
    await wait(()=>taskSelected(ui,live.id),"exact task after one native Home click");check("home-one-pointer-exact-task",true);
    stage="message-round-trip";
    const messageVerification=await verifyConversationMessages({...context,mcp,heartbeat,live,agentId});
    stage="recent-report-step-and-batch-native";
    const activityVerification=await verifyActivityExperience(context,{mcp,live,
      verifyBatch:verifyBatchTaskSend,verifyDisclosure:verifySidebarDisclosureStability});
    const disclosureVerification=activityVerification.disclosure;
    stage="task-navigation-draft";
    const navigation=await verifyTaskNavigation({...context,live});
    stage="native-reading-and-task-grouping";
    const readingVerification=await verifyNativeReadingAndGrouping(context,{mcp,live,agentId});
    stage="gemini-real-save";
    const geminiVerification=await verifyGeminiConfiguration(context);
    stage="full-native-matrix";
    const full=await verifyFullMatrix(context,{live,...navigation});
    stage="message-scrollbars";
    const scrollbars=await verifyScrollbars(context);
    const pages=full.flatMap(combination=>combination.pages);
    stage="simple-native-matrix";
    const simple=await verifySimpleMatrix(context,{live,...navigation,alternativeTaskId:activityVerification.recency.boundary[0].id});
    stage="real-ui-scale-150";
    const highScale=await verifyHighScale(context,{live,...navigation});
    stage="reduced-motion";
    await ui.navigate("overview");await ui.pointer(testId("gemini-config"));
    const motion=await ui.read(String.raw`
      const e=$visible('[data-testid=gemini-drawer]'),s=getComputedStyle(e);
      const css={transitionDuration:s.transitionDuration,transitionDelay:s.transitionDelay,transitionProperty:s.transitionProperty,
        animationDuration:s.animationDuration,animationDelay:s.animationDelay,animationIterationCount:s.animationIterationCount,
        animationName:s.animationName,animationPlayState:s.animationPlayState};
      const times=value=>value.split(',').map(part=>{
        const match=/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(ms|s)$/i.exec(part.trim());
        if(!match)return null;
        const value=Number(match[1])*(match[2].toLowerCase()==='s'?1000:1);
        return Number.isFinite(value)?value:null;
      });
      const durationMs={transition:times(css.transitionDuration),animation:times(css.animationDuration)};
      const delayMs={transition:times(css.transitionDelay),animation:times(css.animationDelay)};
      const maximum=values=>values.length>0&&values.every(Number.isFinite)?Math.max(...values):null;
      return {enabled:document.documentElement.dataset.reducedMotion==='true',css,durationMs,delayMs,
        animationIterationCounts:css.animationIterationCount.split(',').map(value=>value.trim()==='infinite'?'infinite':Number(value)),
        transitionMs:maximum(durationMs.transition),animationMs:maximum(durationMs.animation)};
    `);
    // The frozen foundation.css reduced-motion rule uses a 0.01 ms duration floor.
    const maximumReducedMotionMs=0.01;
    await writeFile(containedPath(directory,join(directory,"reduced-motion-observation.json")),
      JSON.stringify({schemaVersion:"scr.tauri-ui-reduced-motion/v1",recordedAt:new Date().toISOString(),
        durationContract:{maximumMs:maximumReducedMotionMs,source:"apps/desktop/src/renderer/styles/foundation.css"},motion},null,2)+"\n",{flag:"wx"});
    artifacts.push({path:"reduced-motion-observation.json",kind:"computed-style-reduced-motion"});
    const boundedDuration=values=>Array.isArray(values)&&values.length>0&&values.every(value=>Number.isFinite(value)&&value>=0&&value<=maximumReducedMotionMs);
    check("reduced-motion-drawer",motion.enabled===true&&boundedDuration(motion.durationMs.transition)&&boundedDuration(motion.durationMs.animation));await ui.pointer(testId("gemini-close"));
    stage="uncertain-send-no-replay";
    const uncertainVerification=await verifyUncertainSend({...context,mcp});
    await stopFrames();
    check("frame-observation-readable-and-removed",frameObservation?.available===true&&frameObservation.removed===true);
    stage="independent-task-windows";
    const taskWindowVerification=await verifyTaskWindows(context,{live,mcp,agentId});
    artifacts.push({path:"task-windows-observation.json",kind:"native-task-window-isolation"});
    stage="native-task-organization";
    const organizationVerification=await verifyTaskOrganization(context);
    stage="native-window-controls";
    const windowVerification=await verifyNativeWindowControls(context);
    await writeFile(containedPath(directory,join(directory,"window-controls-observation.json")),
      JSON.stringify({schemaVersion:"scr.tauri-ui-window-controls/v1",recordedAt:new Date().toISOString(),windowVerification},null,2)+"\n",{flag:"wx"});
    artifacts.push({path:"window-controls-observation.json",kind:"native-window-controls"});
    check("live-heartbeat-maintained",!heartbeatError);
    stage="built-in-csp-readback";
    const csp=await ui.read(`const meta=document.querySelector('meta[property="csp-nonce"]'),nonce=meta?.nonce;return {noncePresent:typeof nonce==='string'&&/^[A-Za-z0-9+/_-]{8,}={0,2}$/.test(nonce)&&!/^__[A-Z0-9_]+__$/.test(nonce),injectedStyleCount:document.querySelectorAll('style').length,injectedStylesMatch:[...document.querySelectorAll('style')].every(e=>e.nonce===nonce)};`);
    await writeFile(containedPath(directory,join(directory,"csp-observation.json")),
      JSON.stringify({schemaVersion:"scr.tauri-ui-csp-observation/v1",recordedAt:new Date().toISOString(),csp},null,2)+"\n",{flag:"wx"});
    artifacts.push({path:"csp-observation.json",kind:"built-in-csp-readback"});
    check("built-in-real-style-nonce",csp.noncePresent&&csp.injectedStyleCount>0&&csp.injectedStylesMatch);
    const logs=await driver.command("/log","POST",{type:"browser"});
    requireValue(Array.isArray(logs),"Native browser console logs are unavailable.");
    const consoleHealth={errors:logs.filter(entry=>entry.level==="SEVERE").length,warnings:logs.filter(entry=>entry.level==="WARNING").length};
    await writeFile(containedPath(directory,join(directory,"native-console-observation.json")),
      JSON.stringify({schemaVersion:"scr.tauri-ui-native-console/v1",recordedAt:new Date().toISOString(),
        entryCount:logs.length,consoleHealth,logs},null,2)+"\n",{flag:"wx"});
    artifacts.push({path:"native-console-observation.json",kind:"native-browser-console"});
    check("native-console-health",consoleHealth.errors===0&&consoleHealth.warnings===0);
    stage="pending-approval-last";
    await stopHeartbeat();await mcp.close();mcp=null;
    const approvalVerification=await inspectOwnedPendingApproval({driver,directory,signal,capture,
      observeMainPending:({ui:mainUi,requestId})=>verifyPendingApprovalNavigation({...context,ui:mainUi},{requestId}),selectors:{
      dialog:'[data-testid="approval-dialog"]',requester:'[data-testid="approval-requester"]',target:'[data-testid="approval-target"]',defaultFocus:'[data-testid="approval-deny"]',
    }});
    stage="native-close-final";
    const closeVerification=await verifyNativeClose(context);
    return {passed:true,complete:false,checks,artifacts,processId,messageVerification,activityVerification,readingVerification,disclosureVerification,geminiVerification,uncertainVerification,full,simple,pages,highScale,scrollbars,browserScroll:navigation.browserScroll,motion,csp,consoleHealth,taskWindowVerification,organizationVerification,windowVerification,approvalVerification,closeVerification,frameObservation,heartbeatOrderCleanup,driverTransport:driver.transportDiagnostics?.()??null,
      remainingEvidence:["signed-slot/preflight native CSP and mount readiness (isolated manager has no trusted keys)",
        "independent startup failure scenario result","real Windows Chinese IME composition",
        ...(!windowVerification.dragEvidence.verified?["native OS drag loop could not be demonstrated with background WebDriver input"]:[])]};
  } catch(error){
    await stopFrames().catch(()=>undefined);
    await capture(`failure-${stage}.png`).catch(()=>undefined);
    await writeFile(containedPath(directory,join(directory,"failure.json")),`${JSON.stringify({passed:false,stage,checks,artifacts,frameObservation,heartbeatOrderCleanup,driverTransport:driver.transportDiagnostics?.()??null,windowMeasurements:driver.windowMeasurements??[]},null,2)}\n`,{flag:"wx"}).catch(()=>undefined);
    throw new Error(`Native UI acceptance stopped at ${stage}: ${error instanceof Error ? error.message : "unknown failure"}`);
  } finally {removeTransportObserver?.();await stopFrames().catch(()=>undefined);await stopHeartbeat();await mcp?.close();}
}
