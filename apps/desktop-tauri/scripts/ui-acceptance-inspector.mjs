import { requireValue, testId } from "./ui-acceptance-browser.mjs";

const planBodySelector='[data-testid="task-inspector"] .tasks-inspector-body';

async function readPlanPosition(ui,task,draft) {
  return ui.read(String.raw`
    const panels=$allVisible('[data-testid=task-inspector]'),panel=panels[0];
    const bodies=[...panel?.querySelectorAll('.tasks-inspector-body')??[]].filter($isRendered),body=bodies[0];
    const plans=[...body?.querySelectorAll('.tasks-plan')??[]].filter($isRendered),plan=plans[0];
    if(panels.length!==1||bodies.length!==1||plans.length!==1)return {available:false,panelCount:panels.length,bodyCount:bodies.length,planCount:plans.length};
    const rect=e=>{const r=e?.getBoundingClientRect();return r?{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height}:null;};
    const q=value=>Math.round(value*64)/64,number=value=>Number.parseFloat(value)||0;
    const br=rect(body),style=getComputedStyle(body);
    const borders={left:number(style.borderLeftWidth),right:number(style.borderRightWidth),top:number(style.borderTopWidth),bottom:number(style.borderBottomWidth)};
    const verticalScrollbar=body.offsetWidth-body.clientWidth-borders.left-borders.right>0.5;
    const horizontalScrollbar=body.offsetHeight-body.clientHeight-borders.top-borders.bottom>0.5;
    const left=br.left+(verticalScrollbar?body.clientLeft:borders.left),top=br.top+(horizontalScrollbar?body.clientTop:borders.top);
    // Preserve fractional client edges when no scrollbar consumes that dimension.
    const viewport={left:Math.max(0,left),top:Math.max(0,top),
      right:Math.min(innerWidth,verticalScrollbar?left+body.clientWidth:br.right-borders.right),
      bottom:Math.min(innerHeight,horizontalScrollbar?top+body.clientHeight:br.bottom-borders.bottom)};
    const inside=r=>!!r&&r.width>0&&r.height>0&&q(r.left)>=q(viewport.left)&&q(r.right)<=q(viewport.right)&&
      q(r.top)>=q(viewport.top)&&q(r.bottom)<=q(viewport.bottom);
    const rows=[...plan.querySelectorAll('.tasks-preview-steps > .tasks-preview-step')],last=rows.at(-1),expected=arguments[1];
    const titleOf=row=>row?.querySelector('.tasks-preview-step-title');
    const identityMatches=$visible('[data-testid=task-conversation]')?.dataset.taskId===arguments[0]&&
      expected.length>0&&rows.length===expected.length&&rows.every((row,index)=>
        titleOf(row)?.textContent===expected[index].title&&row.dataset.status===expected[index].status);
    const textEvidence=element=>{
      const range=document.createRange();
      if(element)range.selectNodeContents(element);
      const lines=element?[...range.getClientRects()].filter(r=>r.width>0&&r.height>0).map(r=>({
        left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height})): [];
      const hits=lines.map(r=>{const x=(r.left+r.right)/2,y=(r.top+r.bottom)/2,hit=document.elementFromPoint(x,y);
        return {x,y,owned:hit===last||!!last?.contains(hit),hitTag:hit?.tagName??null};});
      return {rect:rect(element),lines,hits,fullyVisible:lines.length>0&&lines.every(inside),
        allHitsOwned:hits.length>0&&hits.every(hit=>hit.owned)};
    };
    const title=textEvidence(titleOf(last)),status=textEvidence(last?.querySelector('.tasks-preview-step-state'));
    const lastRect=rect(last),lastReachable=inside(lastRect)&&title.fullyVisible&&status.fullyVisible&&title.allHitsOwned&&status.allHitsOwned;
    const reachable=e=>{
      if(!$isRendered(e))return false;
      const r=e.getBoundingClientRect();
      if(r.left<0||r.top<0||r.right>innerWidth||r.bottom>innerHeight)return false;
      const hit=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);
      return hit===e||e.contains(hit);
    };
    const input=$visible('[data-testid=message-input]');
    return {available:true,identityMatches,stepCount:rows.length,comparisonResolutionCssPx:1/64,
      scroll:{top:body.scrollTop,max:Math.max(0,body.scrollHeight-body.clientHeight),clientWidth:body.clientWidth,clientHeight:body.clientHeight,
        scrollWidth:body.scrollWidth,scrollHeight:body.scrollHeight,overflowY:style.overflowY,
        overflowing:body.scrollHeight>body.clientHeight+1,rect:br,viewport,
        viewportSource:{horizontal:verticalScrollbar?'integer-client-metrics':'border-box-minus-css-borders',
          vertical:horizontalScrollbar?'integer-client-metrics':'border-box-minus-css-borders'}},
      lastStep:{index:rows.length-1,status:last?.dataset.status??null,rect:lastRect,title,statusText:status,reachable:lastReachable},
      composer:{draftPreserved:input?.value===arguments[2],inputReachable:reachable(input),
        sendReachable:reachable($visible('[data-testid=message-send]')),statusReachable:reachable($visible('[data-testid=task-status-line]'))}};
  `,task.id,task.steps.map(step=>({title:step.title,status:step.status})),draft);
}

function planWheelDelta(state,target) {
  return target===0?-Math.ceil(state.scroll.top+state.scroll.clientHeight):
    Math.abs(target-state.scroll.max)<=1?Math.ceil(state.scroll.max-state.scroll.top+state.scroll.clientHeight):
      Math.round(target-state.scroll.top);
}

async function settledPlanPosition({ui,wait},task,draft,target) {
  let stableTop=null,stableCount=0;
  return wait(async()=>{
    const state=await readPlanPosition(ui,task,draft);
    requireValue(state?.available&&state.identityMatches,"The exact Plan step sequence is unavailable.");
    const ready=target===undefined?state.lastStep.reachable:Math.abs(state.scroll.top-target)<=1;
    if(!ready){stableCount=0;return null;}
    const top=Math.round(state.scroll.top*64)/64;
    stableCount=top===stableTop?stableCount+1:1;stableTop=top;
    return stableCount>=3?state:null;
  },target===undefined?"last Plan step reached by real wheel input":"original Plan scroll position restored");
}

async function verifyLastPlanStep(context,{task,draft,name,captureState}) {
  const {ui,check,capture}=context,evidence={};
  let before=null,failure=null;
  try {
    before=await readPlanPosition(ui,task,draft);evidence.before=before;
    requireValue(before?.available&&before.identityMatches,"Plan reachability requires the exact task and reported step sequence.");
    evidence.overflowing=before.scroll.overflowing;
    if(before.scroll.overflowing) {
      requireValue(/^(auto|scroll)$/.test(before.scroll.overflowY),"The overflowing Plan body is not wheel-scrollable.");
      const r=before.lastStep.rect,v=before.scroll.viewport;
      const target=Math.max(0,Math.min(before.scroll.max,before.scroll.top+(r.top+r.bottom-v.top-v.bottom)/2));
      const deltaY=planWheelDelta(before,target);
      evidence.wheel={targetTop:target,deltaY,attempted:deltaY!==0,responseCompleted:false};
      if(deltaY!==0){await ui.wheel(planBodySelector,deltaY);evidence.wheel.responseCompleted=true;}
      evidence.reached=await settledPlanPosition(context,task,draft);
    } else {
      evidence.wheel={attempted:false,responseCompleted:false,reason:"no-overflow"};
      evidence.reached=before;
    }
    evidence.scrollDifference=evidence.reached.scroll.top-before.scroll.top;
    check(name+"-plan-last-step-reachable",evidence.reached.identityMatches&&evidence.reached.lastStep.reachable);
    const composer=evidence.reached.composer;
    check(name+"-plan-scroll-keeps-composer-reachable",composer.draftPreserved&&composer.inputReachable&&composer.sendReachable&&composer.statusReachable);
    if(captureState)await capture(name+"-plan-last-step.png",{planScroll:evidence});
  }catch(error){
    failure=error;evidence.failureState=await readPlanPosition(ui,task,draft).catch(()=>null);
    await capture(name+"-plan-scroll-failure.png",{planScroll:evidence}).catch(()=>undefined);
  }finally{
    if(before?.available&&evidence.wheel?.attempted)try{
      const current=await readPlanPosition(ui,task,draft);
      requireValue(current?.available&&before.scroll.top<=current.scroll.max+1,"The original Plan scroll position is no longer reachable.");
      const deltaY=planWheelDelta(current,before.scroll.top);
      evidence.restoreWheel={targetTop:before.scroll.top,deltaY,attempted:deltaY!==0,responseCompleted:false};
      if(deltaY!==0){await ui.wheel(planBodySelector,deltaY);evidence.restoreWheel.responseCompleted=true;}
      evidence.restored=await settledPlanPosition(context,task,draft,before.scroll.top);
      evidence.restoreDifference=evidence.restored.scroll.top-before.scroll.top;
      check(name+"-plan-scroll-restored",Math.abs(evidence.restoreDifference)<=1);
    }catch(error){
      evidence.restoreFailed=true;evidence.restoreFailureState=await readPlanPosition(ui,task,draft).catch(()=>null);
      await capture(name+"-plan-scroll-restore-failure.png",{planScroll:evidence}).catch(()=>undefined);
      failure=failure===null?error:new AggregateError([failure,error],"Plan reachability failed: "+failure.message+"; scroll restoration failed: "+error.message);
    }
  }
  if(failure!==null)throw new Error(failure.message+" Plan scroll evidence: "+JSON.stringify(evidence),{cause:failure});
  return evidence;
}

/** Actual Plan control, native input and hit-tested composer; never submits or changes task state. */
export async function verifyPlanInspector(context, {task,draft,name,captureState=false,escape=false}) {
  const {ui,wait,check,capture}=context;
  requireValue(/^[a-z0-9-]+$/u.test(name), "Inspector evidence name is invalid.");
  const before=await ui.read(`
    const e=$visible('[data-testid=message-input]');
    return e?{draft:e.value,start:e.selectionStart,end:e.selectionEnd}:null;`);
  requireValue(before?.draft===draft, "Inspector verification requires the current unsent fixture draft.");
  if(await ui.element(testId("task-inspector"))) {
    await ui.pointer(testId("task-inspector-close"));
    await wait(()=>ui.read("return !$visible('[data-testid=task-inspector]');"), "prior inspector closed");
  }
  // A sidebar may narrow the reading column; a dock uses space above the composer.
  const readingBefore = await ui.read("const rect=e=>{const r=e?.getBoundingClientRect();return r?{left:r.left,width:r.width}:null;};return {reading:rect($visible('[data-testid=message-list]')),composer:rect($visible('[data-testid=message-composer]'))};");
  await ui.pointer(testId("task-plan-open"));
  await wait(()=>ui.element(testId("task-inspector")), "real Plan inspector opened");
  const geometry=await ui.read(`
    const panel=$visible('[data-testid=task-inspector]'),thread=$visible('[data-testid=task-conversation]');
    const input=$visible('[data-testid=message-input]'),send=$visible('[data-testid=message-send]');
    const status=$visible('[data-testid=task-status-line]'),composer=$visible('[data-testid=message-composer]');
    const rect=e=>{const r=e?.getBoundingClientRect();return r?{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height}:null;};
    const reachable=e=>{
      if(!$isRendered(e))return false;
      const r=e.getBoundingClientRect();
      if(r.left<0||r.top<0||r.right>innerWidth||r.bottom>innerHeight)return false;
      const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
      return hit===e||e.contains(hit);
    };
    return {mode:$visible('[data-testid=app-root]')?.dataset.uiMode,placement:panel?.dataset.placement??null,
      panel:rect(panel),conversation:rect(thread),composer:rect(composer),status:rect(status),
      reading:rect($visible('[data-testid=message-list]')),stream:rect($visible('[data-region=conversation]')),
      resolvedPlan:{total:Number(panel?.querySelector('.tasks-plan [role=progressbar]')?.getAttribute('aria-valuemax')),
        resolved:Number(panel?.querySelector('.tasks-plan [role=progressbar]')?.getAttribute('aria-valuenow'))},
      inputReachable:reachable(input),sendReachable:reachable(send),statusReachable:reachable(status),
      draft:input?.value,taskId:thread?.dataset.taskId,
      reportedSteps:arguments[0].every(title=>panel?.textContent?.includes(title))};
  `, task.steps.map(step=>step.title));
  geometry.readingBefore=readingBefore;
  if(captureState) {
    const {draft:fixtureDraft,...evidence}=geometry;
    await capture(`${name}-plan-open.png`,{inspector:{...evidence,draftPreserved:fixtureDraft===draft}});
  }
  check(`${name}-exact-task-plan`,geometry.taskId===task.id&&geometry.reportedSteps);
  check(`${name}-composer-and-status-reachable`,geometry.draft===draft&&geometry.inputReachable&&geometry.sendReachable&&geometry.statusReachable);
  requireValue(geometry.panel&&geometry.composer&&geometry.conversation, "Plan layout readback is missing.");
  const intersectionWidth=Math.min(geometry.panel.right,geometry.composer.right)-Math.max(geometry.panel.left,geometry.composer.left);
  const intersectionHeight=Math.min(geometry.panel.bottom,geometry.composer.bottom)-Math.max(geometry.panel.top,geometry.composer.top);
  check(`${name}-inspector-does-not-cover-composer`,intersectionWidth<=1||intersectionHeight<=1);
  requireValue(geometry.stream, "The conversation scroll viewport is missing.");
  const sidebar=geometry.placement==="sidebar",docked=geometry.placement==="docked";
  check(`${name}-responsive-inspector-placement`,sidebar
    ? geometry.mode==="full"&&geometry.panel.left>=geometry.stream.right-1/64&&geometry.panel.right<=geometry.conversation.right+1/64
    : docked&&geometry.panel.top>=geometry.stream.bottom-1/64&&geometry.panel.bottom<=geometry.composer.top+1/64);
  check(`${name}-inspector-keeps-message-column-readable`,geometry.stream.width>0&&geometry.stream.height>0&&
    (sidebar||["reading","composer"].every(key=>readingBefore[key]&&geometry[key]&&
      Math.abs(readingBefore[key].left-geometry[key].left)<=1/64&&Math.abs(readingBefore[key].width-geometry[key].width)<=1/64)));
  check(`${name}-resolved-count-matches-real-steps`,geometry.resolvedPlan.total===task.steps.length&&
    geometry.resolvedPlan.resolved===task.steps.filter(step=>step.status==="succeeded"||step.status==="skipped").length);
  const planScroll=await verifyLastPlanStep(context,{task,draft,name,captureState});
  const useEscape=escape;
  if(useEscape) await ui.keys(await ui.element(testId("task-inspector-close")),"\uE00C");
  else await ui.pointer(testId("task-inspector-close"));
  await wait(()=>ui.read("return !$visible('[data-testid=task-inspector]');"), "Plan inspector dismissal");
  const after=await ui.read(`
    const input=$visible('[data-testid=message-input]'),trigger=$visible('[data-testid=task-plan-open]');
    return {draft:input?.value,start:input?.selectionStart,end:input?.selectionEnd,focusRestored:!!trigger&&document.activeElement===trigger};
  `);
  check(`${name}-close-restores-trigger-focus`,after.focusRestored);
  check(`${name}-close-preserves-draft-and-caret`,after.draft===before.draft&&after.start===before.start&&after.end===before.end);
  const {draft:fixtureDraft,...evidence}=geometry;
  return {...evidence,planScroll,dismissal:useEscape?"native-escape":"native-pointer",focusRestored:after.focusRestored,draftAndCaretPreserved:true};
}
