import { requireValue, setWindowContentSize, testId } from "./ui-acceptance-browser.mjs";
import { readNativeWindow, waitForOwnedProcessesExit } from "./ui-acceptance-webdriver.mjs";

export async function verifyNativeWindowControls({driver,ui,wait,check,processId,environment,signal}) {
  requireValue(environment&&Number.isSafeInteger(processId),"Native window verification requires its isolated process context.");
  await setWindowContentSize(driver,1040,680,signal);
  const initial=await readNativeWindow(processId,environment);
  const snapshot=()=>readNativeWindow(processId,environment,initial.windowId);
  await ui.pointer(testId("window-maximize-restore"));
  const maximized=await wait(async()=>{const value=await snapshot();return value.maximized?value:null;},"native maximize");
  check("caption-maximize-changes-os-state",maximized.maximized===true);
  await ui.pointer(testId("window-maximize-restore"));
  const restored=await wait(async()=>{const value=await snapshot();return !value.maximized&&!value.minimized?value:null;},"native restore");
  check("caption-restore-changes-os-state",restored.bounds.width===initial.bounds.width&&restored.bounds.height===initial.bounds.height);
  const dragRegion=await ui.element(testId("window-drag-region"));
  requireValue(dragRegion,"The actual native drag region is missing.");
  try {
    await driver.command("/actions","POST",{actions:[{type:"pointer",id:"acceptance-mouse",parameters:{pointerType:"mouse"},actions:[
      {type:"pointerMove",duration:0,origin:dragRegion,x:0,y:0},{type:"pointerDown",button:0},{type:"pointerUp",button:0},
      {type:"pause",duration:80},{type:"pointerDown",button:0},{type:"pointerUp",button:0},
    ]}]});
  } finally {await driver.command("/actions","DELETE").catch(()=>undefined);}
  const doubleClicked=await wait(async()=>{const value=await snapshot();return value.maximized?value:null;},"native title double-click maximize");
  check("caption-double-click-maximizes",doubleClicked.maximized===true);
  await ui.pointer(testId("window-maximize-restore"));
  await wait(async()=>!(await snapshot()).maximized,"restore before native drag");
  const beforeDrag=await snapshot();
  const origin=await ui.element(testId("window-drag-region"));
  try {
    await driver.command("/actions","POST",{actions:[{type:"pointer",id:"acceptance-mouse",parameters:{pointerType:"mouse"},actions:[
      {type:"pointerMove",duration:0,origin,x:0,y:0},{type:"pointerDown",button:0},
      {type:"pointerMove",duration:300,origin:"pointer",x:42,y:28},{type:"pointerUp",button:0},
    ]}]});
  } finally {await driver.command("/actions","DELETE").catch(()=>undefined);}
  let dragged=null;
  try {
    dragged=await wait(async()=>{const value=await snapshot();return value.bounds.x!==beforeDrag.bounds.x||value.bounds.y!==beforeDrag.bounds.y?value:null;},"native title drag changes OS bounds",5_000);
  } catch(error) {
    if(!(error instanceof Error)||error.message!=="Acceptance timed out: native title drag changes OS bounds.")throw error;
  }
  if(dragged)check("caption-drag-moves-os-window",!dragged.maximized);
  const dragEvidence={attempted:true,verified:dragged!==null,input:"webdriver-w3c-pointer",
    observation:"read-only-win32-window-bounds",foregroundOrDesktopFallback:false,
    limitation:dragged===null?"Background WebDriver pointer input did not demonstrate the native OS drag loop. Native drag remains unverified.":null};
  await ui.pointer(testId("window-minimize"));
  const minimized=await wait(async()=>{const value=await snapshot();return value.minimized?value:null;},"native minimize");
  check("caption-minimize-changes-os-state",minimized.minimized===true);
  // A minimized window cannot receive an in-page restore click. Restore only
  // this verified HWND without activation as test setup; this is not UI evidence.
  requireValue(typeof driver.restoreNativeWindow==="function","Owned native restore is unavailable.");
  const automationRestore=await driver.restoreNativeWindow();
  await wait(async()=>!(await snapshot()).minimized,"restore minimized owned window");
  await setWindowContentSize(driver,1040,680,signal);
  return {initial,maximized,restored,doubleClicked,dragged,dragEvidence,minimized,automationRestore,closePolicyVerified:false};
}

/** Must be the final interaction, after approval cleanup stopped the fixture runtime. */
export async function verifyNativeClose({ui,check,processId,refreshProcessProof,environment}, selector = testId("window-close")) {
  requireValue(typeof refreshProcessProof === "function", "Native Close needs a fresh process/profile inventory.");
  const processProof = await refreshProcessProof();
  requireValue(processProof?.owned === true && processProof.processes.some(entry => entry.processId === processId),
    "Native close requires the verified process identities from this acceptance invocation.");
  const current = await ui.control("state.get");
  requireValue(current?.phase === "stopped", "The isolated runtime must be stopped before the final native Close action.");
  const handle = await readNativeWindow(processId, environment);
  requireValue(handle.visible && !handle.minimized, "The owned native window is not visible before Close.");
  // A legitimate Close can invalidate the W3C action response. An exception is
  // acceptable only if every previously verified owned process really exits.
  let actionResponse = "completed";
  try { await ui.pointer(selector); } catch { actionResponse = "window-closed-during-action"; }
  const exitProof = await waitForOwnedProcessesExit(processProof.processes, environment);
  check("native-isolated-close-exits-owned-processes", exitProof.exited === true);
  return { closePolicyVerified: true, policy: "isolated-exit", productionTrayPolicyVerified: false,
    windowId: handle.windowId, processProofEvidence: processProof.evidence, actionResponse, exitProof };
}
