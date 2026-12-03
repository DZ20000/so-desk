import { requireValue, setWindowContentSize, testId } from "./ui-acceptance-browser.mjs";
import { setPreferences } from "./ui-acceptance-matrix.mjs";
import { chooseSidebarTaskAction } from "./ui-acceptance-sidebar-navigation.mjs";

const pane = id => '[data-testid="task-conversation"][data-task-id="' + id + '"]';
const input = id => pane(id) + ' [data-testid="message-input"]';
const stream = id => pane(id) + ' [data-region="conversation"]';
const plan = id => pane(id) + ' [data-testid="task-inspector"]';
const toggle = id => pane(id) + ' [data-testid="task-plan-open"]';
const closePlan = id => pane(id) + ' [data-testid="task-inspector-close"]';
const probeKey = "__scrAcceptanceTaskComparison";

async function reading(ui, id, markerId = "") {
  return ui.read(`
    const p=$visible(arguments[0]),r=p?.querySelector('[data-region=conversation]');
    if(!r)return null;const rr=r.getBoundingClientRect();
    const row=[...p.querySelectorAll('[data-message-id]')].find(e=>{const b=e.getBoundingClientRect();return b.bottom>rr.top+1&&b.top<rr.bottom-1;});
    return {top:r.scrollTop,max:r.scrollHeight-r.clientHeight,height:r.clientHeight,
      anchor:row?{id:row.dataset.messageId,offset:row.getBoundingClientRect().top-rr.top}:null,
      markerSeen:!!p.querySelector('[data-message-id="'+CSS.escape(arguments[1])+'"]')};
  `, pane(id), markerId);
}

/** Real pointer, wheel, keyboard and MCP replies; the two panes never request another OS window. */
export async function verifyTaskComparison(context, { first, second, mcp, agentId, revealTask }) {
  const { driver, ui, wait, check, capture, fixture, signal } = context;
  requireValue(first.id !== second.id && [first.id,second.id].every(id => /^[a-zA-Z0-9-]+$/u.test(id)),
    "Comparison requires two exact isolated task IDs.");
  const original = await ui.read("return {width:innerWidth,height:innerHeight,language:document.documentElement.lang,theme:document.documentElement.dataset.theme};");
  requireValue(["en","zh-CN"].includes(original.language) && ["light","dark"].includes(original.theme),
    "Comparison preferences must be the known native matrix fixture.");
  await setWindowContentSize(driver,1360,860,signal);
  const handlesBefore = await driver.command("/window/handles");
  const nativeBefore = await driver.readNativeWindow();
  const draftA = await ui.read("return $visible(arguments[0])?.value;", input(first.id));
  requireValue(typeof draftA === "string", "The first comparison draft is unavailable.");
  await chooseSidebarTaskAction(context,first.id,"beside");
  await wait(() => ui.element(testId("task-compare-dialog")), "named comparison chooser");
  await ui.choose(testId("task-compare-select"), second.id);
  check("comparison-reviews-both-task-titles", await ui.read(
    "return $visible('[data-testid=task-compare-source]')?.textContent.includes(arguments[0])&&$visible('[data-testid=task-compare-target]')?.textContent.includes(arguments[1]);", first.title, second.title));
  await ui.pointer(testId("task-compare-apply"));
  await wait(() => ui.read("const e=$visible('[data-testid=task-conversations]');return e?.dataset.split==='true'&&e.dataset.narrow==='false'&&$allVisible('[data-testid=task-conversation]').length===2;"), "two visible app-owned task panes");
  const geometry = await ui.read(`
    const a=$visible(arguments[0]),b=$visible(arguments[1]),rect=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};};
    const ai=a?.querySelector('[data-testid=message-input]'),bi=b?.querySelector('[data-testid=message-input]');
    if(!a||!b||!ai||!bi)return null;
    if(window[arguments[2]])throw new Error("Previous comparison observation remains.");
    window[arguments[2]]={a,b,ai,bi};
    return {a:rect(a),b:rect(b),taskA:a.dataset.taskId,taskB:b.dataset.taskId,draftB:bi.value,
      labelled:ai.id!==bi.id&&!!a.querySelector('label[for="'+CSS.escape(ai.id)+'"]')&&!!b.querySelector('label[for="'+CSS.escape(bi.id)+'"]')};
  `,pane(first.id),pane(second.id),probeKey);
  requireValue(geometry && typeof geometry.draftB === "string", "Comparison pane geometry is missing.");
  check("comparison-two-distinct-panes", geometry.taskA===first.id&&geometry.taskB===second.id&&geometry.a.width>0&&geometry.b.width>0&&
    geometry.a.right<=geometry.b.left+1/64&&Math.abs(geometry.a.top-geometry.b.top)<=1/64&&geometry.labelled);
  const handlesAfter = await driver.command("/window/handles"),nativeAfter = await driver.readNativeWindow();
  check("comparison-opens-no-native-window", JSON.stringify(handlesAfter)===JSON.stringify(handlesBefore)&&nativeAfter.windowId===nativeBefore.windowId&&
    ["x","y","width","height"].every(key=>nativeAfter.physicalBounds[key]===nativeBefore.physicalBounds[key]));
  const draftB = "Second-pane unsent draft " + fixture.runId;
  await ui.fill(input(second.id),draftB);
  check("comparison-drafts-remain-task-scoped", await ui.read("return $visible(arguments[0])?.value===arguments[2]&&$visible(arguments[1])?.value===arguments[3];",input(first.id),input(second.id),draftA,draftB));
  await ui.pointer(toggle(first.id)); await wait(() => ui.element(plan(first.id)), "first pane plan");
  await ui.pointer(toggle(second.id)); await wait(() => ui.element(plan(second.id)), "second pane plan");
  check("comparison-plan-labels-are-distinct",await ui.read(`
    const a=$visible(arguments[0]),b=$visible(arguments[1]);if(!a||!b)return false;
    const ai=a.getAttribute('aria-labelledby'),bi=b.getAttribute('aria-labelledby');
    return ai!==bi&&a.contains(document.getElementById(ai))&&b.contains(document.getElementById(bi));
  `,plan(first.id),plan(second.id)));
  await ui.pointer(closePlan(first.id));
  check("comparison-close-plan-keeps-neighbour",await ui.read("return !$visible(arguments[0])&&!!$visible(arguments[1])&&document.activeElement===$visible(arguments[2]);",plan(first.id),plan(second.id),toggle(first.id)));
  await ui.keys(await ui.element(closePlan(second.id)),"\uE00C");
  check("comparison-keyboard-close-returns-own-focus",await ui.read("return !$visible(arguments[0])&&document.activeElement===$visible(arguments[1]);",plan(second.id),toggle(second.id)));
  await capture("task-comparison-wide.png",{kind:"two-app-owned-task-panes",firstTaskId:first.id,secondTaskId:second.id,geometry});

  await setWindowContentSize(driver,1040,740,signal);
  await wait(() => ui.read("return $visible('[data-testid=task-conversations]')?.dataset.narrow==='true';"), "narrow comparison tabs");
  await ui.pointer(testId("task-compare-tab-0"));
  await ui.wheel(stream(first.id),-700);
  const before = await wait(async()=>{const value=await reading(ui,first.id);return value&&value.anchor&&value.max-value.top>300?value:null;},
    "first pane manually reading earlier messages");
  await ui.pointer(testId("task-compare-tab-1"));
  check("comparison-narrow-keeps-both-mounted",await ui.read(`
    const p=window[arguments[2]];return !!p&&document.querySelector(arguments[0])===p.a&&document.querySelector(arguments[1])===p.b&&
      !!p.a.closest('[hidden][inert]')&&!p.b.closest('[hidden],[inert]')&&p.ai.value===arguments[3]&&p.bi.value===arguments[4];
  `,pane(first.id),pane(second.id),probeKey,draftA,draftB));
  const marker = "Hidden comparison reply " + fixture.runId;
  const result = await mcp.tool("tasks.message.send",{taskId:first.id,agentId,agentName:"Acceptance live Agent",content:marker});
  const saved = result.messages.findLast(message=>message.content===marker&&message.agentId===agentId);
  requireValue(saved?.role==="assistant","The hidden-pane reply was not stored by the expected fixture Agent.");
  // A native request for the already-selected route must reveal A even though B was the visible narrow pane.
  await revealTask(first.id);
  const observations=[];let settled=0;
  const after = await wait(async()=>{
    const value=await reading(ui,first.id,saved.id);if(!value)return null;
    observations.push(value);
    requireValue(Math.abs(value.top-before.top)<=2,"Returning to the hidden pane moved away from the manually selected history.");
    settled=value.markerSeen?settled+1:0;return settled>=3?value:null;
  },"hidden pane reply rendered without losing its history position");
  check("comparison-hidden-reply-preserves-history",after.anchor?.id===before.anchor.id&&Math.abs(after.anchor.offset-before.anchor.offset)<=2&&
    after.max-after.top>300&&observations.every(value=>Math.abs(value.top-before.top)<=2));
  check("comparison-same-task-reveal-and-drafts",await ui.read(`
    const p=window[arguments[2]];return document.querySelector(arguments[0])===p.a&&document.querySelector(arguments[1])===p.b&&
      !p.a.closest('[hidden],[inert]')&&!!p.b.closest('[hidden][inert]')&&p.ai.value===arguments[3]&&p.bi.value===arguments[4];
  `,pane(first.id),pane(second.id),probeKey,draftA,draftB));
  await capture("task-comparison-narrow-history.png",{kind:"hidden-pane-history-retained",before,after,observations,replyId:saved.id});

  await setWindowContentSize(driver,1360,860,signal);
  await setPreferences(context,{language:original.language,theme:original.theme,scale:"1.5"});
  await revealTask(first.id);
  await wait(() => ui.read("return $visible('[data-testid=task-conversations]')?.dataset.narrow==='true'&&$visible(arguments[0])?.value===arguments[1];",input(first.id),draftA),"150 percent comparison tab and draft");
  await ui.pointer(toggle(first.id)); await wait(() => ui.element(plan(first.id)), "150 percent docked plan");
  const scale = await ui.read(`
    const p=$visible(arguments[0]),r=p?.querySelector('[data-region=conversation]'),plan=p?.querySelector('[data-testid=task-inspector]'),composer=p?.querySelector('[data-testid=message-composer]');
    const rect=e=>{const r=e?.getBoundingClientRect();return r?{left:r.left,right:r.right,top:r.top,bottom:r.bottom}:null;};
    const reachable=e=>{if(!$isRendered(e))return false;const r=e.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&(hit===e||e.contains(hit));};
    return {placement:plan?.dataset.placement,plan:rect(plan),stream:rect(r),composer:rect(composer),
      inputReachable:reachable(p?.querySelector('[data-testid=message-input]')),sendReachable:reachable(p?.querySelector('[data-testid=message-send]'))};
  `,pane(first.id));
  await capture("task-comparison-scale-150.png",{kind:"comparison-150-percent",scale});
  check("comparison-150-percent-separated-plan-and-composer",scale.placement==="docked"&&scale.plan&&scale.stream&&scale.composer&&
    scale.plan.top>=scale.stream.bottom-1/64&&scale.plan.bottom<=scale.composer.top+1/64&&scale.inputReachable&&scale.sendReachable);
  await ui.keys(await ui.element(closePlan(first.id)),"\uE00C");
  await setPreferences(context,{language:original.language,theme:original.theme,scale:"1"});
  await revealTask(first.id);
  await setWindowContentSize(driver,1040,740,signal);
  await wait(() => ui.element(testId("task-compare-tab-1")),"comparison tabs for fixture draft restoration");
  await ui.pointer(testId("task-compare-tab-1"));await ui.fill(input(second.id),geometry.draftB);
  await ui.pointer(testId("task-compare-tab-0"));await ui.fill(input(first.id),draftA);
  await ui.pointer(testId("task-compare-close"));
  await wait(() => ui.read("return $visible('[data-testid=task-conversations]')?.dataset.split==='false'&&$allVisible('[data-testid=task-conversation]').length===1&&$visible(arguments[0])?.value===arguments[1];",input(first.id),draftA),"comparison closed with the original task and draft");
  await ui.read("delete window[arguments[0]];return true;",probeKey);
  await setWindowContentSize(driver,original.width,original.height,signal);
  check("comparison-keeps-original-native-window-count",JSON.stringify(await driver.command("/window/handles"))===JSON.stringify(handlesBefore));
  return {taskIds:[first.id,second.id],geometry,history:{before,after,observations,replyId:saved.id},scale,nativeWindowCount:handlesBefore.length,fixtureDraftsRestored:true};
}
