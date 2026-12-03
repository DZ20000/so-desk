import { browser, requireValue, setWindowContentSize, testId, waitFor } from "./ui-acceptance-browser.mjs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { prepare as prepareTasks, readFixture } from "./ui-acceptance-fixture.mjs";

const chatgpt = {kind:"chatgpt",title:"Verification follow-up",url:"https://chatgpt.com/c/99999999-8888-4777-8666-555555555555"};
const codex = {kind:"codex",title:"Task implementation",url:"codex://threads/11111111-2222-4333-8444-555555555555"};

export async function prepare(context) {
  const fixture = await prepareTasks(context);
  const {TaskRegistry} = await import("../../../packages/control-plane/dist/task-registry.js");
  const registry = new TaskRegistry({databasePath:join(context.userDataDirectory,"tasks.sqlite")});
  try {
    for (const relatedConversation of [chatgpt,codex]) registry.claimTask({
      taskId:fixture.attentionTaskIds.at(-1),agentId:"ui-acceptance-archive-24",agentName:"Acceptance archive Agent",relatedConversation,
    },"ui-acceptance-fixture","ui-acceptance-archive-session-24");
  } finally { registry.close(); }
  return fixture;
}

export async function chooseSidebarTaskAction({ui,wait},taskId,action) {
  const trigger='[data-testid=sidebar-conversation-menu][data-conversation-id="'+taskId+'"]';
  await ui.hover('[data-testid=task-entry][data-task-id="'+taskId+'"]');
  await ui.pointer(trigger);
  const item=await wait(()=>ui.read("return $allVisible('[role=menuitem]').find(e=>e.dataset.key===arguments[0])??null;",action),"sidebar task menu "+action);
  await ui.pointer(item);
}

async function verifyProjectPicker({ ui, wait, check }, projectId) {
  const groupTitle = '[data-testid=sidebar-projects] h2 button';
  const project = '[data-testid=sidebar-project][data-project-id="'+projectId+'"]';
  if(!await ui.element(project)) await ui.pointer(groupTitle);
  await ui.pointer(project);
  await wait(() => ui.read("return $visible(arguments[0])?.getAttribute('aria-expanded')==='true';", project), "inline project expansion");
  check("project-expands-in-sidebar-without-navigation", await ui.read("return $visible('[data-testid=route-content]')?.dataset.route==='overview';"));
  const list = await ui.read("return $visible(arguments[0]).getAttribute('aria-controls');", project);
  const rows = '[id="'+list+'"] [data-testid=task-entry]';
  const firstId = await ui.read("return $visible(arguments[0])?.dataset.taskId;", rows);
  requireValue(typeof firstId === "string", "Project has no selectable conversation.");
  check("project-conversation-uses-full-width",await fullRowWidth(ui,rows));
  await ui.hover(rows);
  const scroll = () => ui.read("return $visible('[data-testid=sidebar-live-tasks]').scrollTop;");
  const before = await scroll();
  await ui.pointer(rows);
  await wait(() => ui.read("return $visible('[data-testid=task-conversation]')?.dataset.taskId===arguments[0];",firstId), "project opens exact conversation");
  check("selecting-task-keeps-sidebar-scroll", Math.abs(await scroll()-before)<2);
  check("selecting-task-keeps-project-open", await ui.read("return $visible(arguments[0])?.getAttribute('aria-expanded')==='true';",project));
  await ui.pointer(groupTitle);
  check("whole-project-list-collapses-on-header-click", !await ui.element(project) && !await ui.element(rows));
  check("collapse-whole-group-keeps-recent-and-conversation", await ui.read("return !!$visible('[data-testid=sidebar-recent]') && $visible('[data-testid=task-conversation]')?.dataset.taskId===arguments[0];",firstId));
  await ui.key("\uE007");
  await wait(() => ui.read("return $visible(arguments[0])?.getAttribute('aria-expanded')==='true' && !!$visible(arguments[1]);",project,rows), "Enter reopens the project group with its expanded children");
  await ui.key(" ");
  check("whole-project-list-collapses-with-space", !await ui.element(project));
  await ui.pointer(groupTitle);
  await ui.pointer(project);
  check("collapse-keeps-open-conversation", await ui.read("return $visible(arguments[0])?.getAttribute('aria-expanded')==='false' && $visible('[data-testid=task-conversation]')?.dataset.taskId===arguments[1];",project,firstId));
  await ui.pointer(groupTitle);
  check("recent-remains-visible-after-collapsing-projects", !!await ui.element(testId("sidebar-recent")));
  return {projectId,firstId,before};
}

async function fullRowWidth(ui,selector) {
  return ui.read("const b=$visible(arguments[0]);return !!b&&Math.abs(b.getBoundingClientRect().width-b.closest('.shell-conversation-row').getBoundingClientRect().width)<0.5;",selector);
}

async function verifyRelatedMenu({ui,driver,directory,fixture,check,wait}) {
  const taskId=fixture.attentionTaskIds.at(-1);
  const row='[data-testid=task-entry][data-task-id="'+taskId+'"]';
  const trigger='[data-testid=sidebar-conversation-menu][data-conversation-id="'+taskId+'"]';
  const item=key=>'[role=menuitem][data-key="'+key+'"]';
  const registered=await ui.control("tasks.get",{taskId,messageLimit:1});
  requireValue(registered.relatedConversations?.map(link=>link.url).join(",")===[codex.url,chatgpt.url].join(","),"The isolated Task must own both registered links.");
  // Capture only this test window's clipboard and desktop-launch boundary. The user keeps their clipboard and foreground window.
  await ui.read(`
    window.linkActions={copied:[],opened:[]};
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.linkActions.copied.push(text);}}});
    window.sovereign.openRelatedConversation=async (taskId,url)=>{window.linkActions.opened.push({taskId,url});};
    return true;
  `);
  await ui.hover(trigger);
  check("more-highlights-whole-row",await ui.read("const e=$visible(arguments[0]);return getComputedStyle(e).backgroundColor==='rgba(0, 0, 0, 0)' && getComputedStyle(e.closest('.shell-conversation-row')).backgroundColor!=='rgba(0, 0, 0, 0)';",trigger));
  const openMenu=async method=>{
    if(method==="context") await ui.pointer(row,2);
    else if(method==="keyboard") await ui.keys(await ui.element(row),"\uE008\uE03A\uE000");
    else { await ui.hover(row); await ui.pointer(trigger); }
    return await wait(()=>ui.read("const e=$visible(arguments[0]);return e&&e.getAttribute('aria-disabled')!=='true'&&e.textContent.includes(arguments[1]);",item("copy-current"),codex.title),"registered default via "+method);
  };
  await openMenu("context");
  check("right-click-opens-conversation-actions",!!await ui.element(item("pin")));
  await ui.pointer(item("copy-current"));
  await openMenu("keyboard");
  await ui.key("\uE00C");
  await wait(()=>ui.read("return !$visible('[role=menu]');"),"keyboard context menu dismisses");
  for (const [index,link] of [codex,chatgpt].entries()) {
    for(const action of ["copy:", "open:"]) {
      await openMenu("more");
      await ui.pointer(item("related"));
      const choice=await wait(()=>ui.element(item(action+link.url)),action+" linked conversation");
      if(index===0 && action==="copy:") await writeFile(join(directory,"sidebar-related.png"),Buffer.from(await driver.command("/screenshot"),"base64"));
      await ui.pointer(choice);
    }
  }
  const captured=await ui.read("return window.linkActions;");
  check("copy-default-and-both-links",captured.copied.join(",")===[codex.url,codex.url,chatgpt.url].join(","));
  check("open-exact-linked-destinations",captured.opened.map(x=>x.url).join(",")===[codex.url,chatgpt.url].join(",")&&captured.opened.every(x=>x.taskId===taskId));
  check("link-actions-keep-current-workbench",await ui.read("return $visible('[data-testid=route-content]').dataset.route==='overview';"));
  return captured;
}

/** Standalone real WebView2 entry for the same interaction checked by the complete desktop suite. */
export async function run({driver,directory,signal}) {
  const ui=browser(driver,signal),fixture=await readFixture(directory),checks={};
  const wait=(read,name)=>waitFor(read,name,25_000,signal);
  await wait(()=>ui.read("return document.querySelector('[data-testid=startup-state]')?.dataset.phase==='ready';"),"startup ready");
  if(await ui.element(testId("exit-simple"))) await ui.pointer(testId("exit-simple"));
  await ui.navigate("overview");
  await setWindowContentSize(driver,1360,860,signal);
  const check=(name,passed)=>{checks[name]=passed;requireValue(passed,name);};
  try {
    const fit=await ui.read(`
      const sidebar=$visible('.shell-sidebar'),list=$visible('[data-testid=sidebar-live-tasks]'),resize=$visible('[data-testid=sidebar-resize]');
      const choice=$visible('[data-testid=sidebar-recent] [data-testid=task-entry]'),row=choice.closest('.shell-conversation-row');
      const rect=e=>e.getBoundingClientRect();
      return {edge:rect(sidebar).right-rect(list).right,resizeOverlap:rect(list).right-rect(resize).left,
        row:rect(row).width,choice:rect(choice).width,gutter:list.offsetWidth-list.clientWidth,scrolls:list.scrollHeight>list.clientHeight};
    `);
    await writeFile(join(directory,"sidebar-fit.json"),JSON.stringify(fit));
    check("scrollbar-near-divider-with-separate-resize-hit",fit.edge>=2&&fit.edge<=4.5&&fit.resizeOverlap<=0.5&&fit.scrolls);
    check("idle-row-uses-full-width",Math.abs(fit.choice-fit.row)<0.5);
    const hit=await ui.read(`
      const nav=$visible('.shell-sidebar'),list=$visible('[data-testid=sidebar-live-tasks]'),edge=$visible('[data-testid=sidebar-resize]');
      const sr=nav.getBoundingClientRect(),lr=list.getBoundingClientRect(),er=edge.getBoundingClientRect(),y=Math.round(lr.top+32);
      const thumbX=Math.round(lr.right-3),resizeX=Math.round(sr.right);
      return {thumb:list.contains(document.elementFromPoint(thumbX,y)),resize:document.elementFromPoint(resizeX,y)===edge,x:resizeX,y,before:sr.width};
    `);
    check("scroll-track-and-resize-edge-have-distinct-pointer-targets",hit.thumb&&hit.resize);
    try {
      await driver.command("/actions","POST",{actions:[{type:"pointer",id:"sidebar-fit-resize",parameters:{pointerType:"mouse"},actions:[
        {type:"pointerMove",duration:0,origin:"viewport",x:hit.x,y:hit.y},{type:"pointerDown",button:0},
        {type:"pointerMove",duration:120,origin:"viewport",x:hit.x+16,y:hit.y},{type:"pointerUp",button:0}]}]});
    } finally { await driver.command("/actions","DELETE"); }
    check("drag-resizes-sidebar-by-requested-distance",await ui.read("return Math.abs($visible('.shell-sidebar').getBoundingClientRect().width-arguments[0]-16)<1;",hit.before));
    const id=fixture.attentionTaskIds.at(-1);
    await chooseSidebarTaskAction({ui,wait},id,"pin");
    const pinned='[data-testid=sidebar-pinned] [data-testid=task-entry]';
    await wait(()=>ui.element(pinned),"pinned conversation");
    check("pinned-conversation-uses-full-width",await fullRowWidth(ui,pinned));
    await chooseSidebarTaskAction({ui,wait},id,"pin");
    const links=await verifyRelatedMenu({ui,driver,directory,fixture,check,wait});
    const css=await ui.read("return {userAgent:navigator.userAgent,rounded:CSS.supports('border-radius','clamp(12px, calc(0.5vw + 7px), 17px)'),continuous:CSS.supports('corner-shape','superellipse(1.7)')};");
    await writeFile(join(directory,"sidebar-css-support.json"),JSON.stringify(css));
    await ui.pointer(testId("shell-menu"));
    check("title-menu-six-primary-destinations",await ui.read("return ['nav-overview','nav-approvals','sidebar-all-conversations','nav-developer-toggle','enter-simple','nav-settings'].every(id=>$visible('[data-testid='+id+']'));"));
    await ui.key("\uE00C");
    for(const route of ["settings","tasks","approvals","terminal","python","browser","computer","workflows","overview"]) await ui.navigate(route);
    await ui.menuAction("enter-simple");
    await wait(()=>ui.element(testId("exit-simple")),"companion via application menu");
    await ui.pointer(testId("exit-simple"));
    await wait(()=>ui.element(testId("shell-menu")),"return to full workbench");
    check("application-menu-routes-and-companion-return",true);
    const result=await verifyProjectPicker({ui,wait,check},fixture.archiveProjectId);
    check("composer-has-no-standing-info-button",!await ui.element(".tasks-statusline-info"));
    check("conversation-has-no-duplicate-window-or-split-buttons",!await ui.element(testId("task-open-window"))&&!await ui.element(testId("task-open-beside")));
    const history = testId("sidebar-live-tasks");
    const scrolled = () => ui.read("return $visible(arguments[0]).scrollTop;",history);
    await ui.wheel(history,340);
    await wait(async()=>await scrolled()>0,"scrolling a real list of recent tasks");
    const visibleRecent = await ui.read(`
      const list=$visible(arguments[0]),rect=list.getBoundingClientRect();
      const row=$allVisible('[data-testid=sidebar-recent] [data-testid=task-entry]').find(e=>{
        const r=e.getBoundingClientRect();return r.top>=rect.top+3 && r.bottom<=rect.bottom-3 && e.dataset.taskId!==arguments[1];});
      return row?{taskId:row.dataset.taskId,scroll:list.scrollTop}:null;
    `,history,result.firstId);
    requireValue(visibleRecent,"Missing visible recent conversation after scrolling.");
    const target='[data-testid=sidebar-recent] [data-task-id="'+visibleRecent.taskId+'"]';
    await ui.pointer(target);
    await wait(()=>ui.read("return $visible('[data-testid=task-conversation]')?.dataset.taskId===arguments[0];",visibleRecent.taskId),"recent opens exact task");
    check("nonzero-scroll-preserved-on-recent-switch",Math.abs(await scrolled()-visibleRecent.scroll)<2);
    await ui.hover(testId("shell-menu"));
    const menu='[data-testid=sidebar-conversation-menu][data-conversation-id="'+visibleRecent.taskId+'"]';
    check("idle-menu-overlays-without-intercepting-the-time",await ui.read("const e=$visible(arguments[0]),time=e.parentElement.querySelector('.tasks-row-age');return getComputedStyle(e).position==='absolute'&&getComputedStyle(e).opacity==='0'&&getComputedStyle(e).pointerEvents==='none'&&getComputedStyle(time).visibility==='visible';",menu));
    await ui.hover(target);
    check("row-menu-visible-on-hover",await ui.read("const e=$visible(arguments[0]);return getComputedStyle(e).opacity==='1'&&getComputedStyle(e.parentElement.querySelector('.tasks-row-age')).visibility==='hidden';",menu));
    const detail=await ui.control("tasks.get",{taskId:visibleRecent.taskId,messageLimit:1});
    const tip=await wait(()=>ui.read(`
      const t=$visible('[data-testid=sidebar-task-tooltip]');if(!t?.querySelector('time'))return null;
      const css=getComputedStyle(t),base=getComputedStyle(document.documentElement),row=$visible('[data-testid=sidebar-recent] [aria-current=page]'),rowStyle=getComputedStyle(row.closest('.shell-conversation-row'));
      const sample=t.cloneNode(true);sample.removeAttribute('data-testid');sample.removeAttribute('id');sample.style.cssText='visibility:hidden;position:fixed;';sample.children[0].textContent='SO';sample.children[1].textContent='E:/SO';sample.children[2].textContent='创建于 11月27日 15:05';document.body.append(sample);
      const sampleHeight=sample.offsetHeight;sample.remove();
      return {project:t.children[0].textContent,path:t.children[1].textContent,created:t.querySelector('time').dateTime,
        curve:css.cornerShape,radius:css.borderTopLeftRadius,height:t.offsetHeight,sampleHeight,theme:document.documentElement.dataset.theme,
        material:document.documentElement.dataset.windowMaterial,base:base.getPropertyValue('--bg-base'),solid:base.getPropertyValue('--bg-base-solid'),
        fillSelected:base.getPropertyValue('--fill-selected'),rowText:getComputedStyle(row).color,rowBackground:rowStyle.backgroundColor,
        tooltipBase:css.backgroundColor,tooltipOverlay:css.backgroundImage};
    `),"real task identity and creation date in hover tooltip");
    check("tooltip-matches-selected-task",tip.project===detail.task.projectName&&tip.path===detail.task.projectRoot&&tip.created===detail.task.createdAt);
    await writeFile(join(directory,"sidebar-tooltip.png"),Buffer.from(await driver.command("/screenshot"),"base64"));
    await ui.key("\uE00C");
    await wait(()=>ui.read("return !$visible('[data-testid=sidebar-task-tooltip]');"),"Escape dismisses the task tooltip");
    const dense=await ui.read("const rows=$allVisible('[data-testid=sidebar-recent] .shell-conversation-row');const a=rows[0].getBoundingClientRect(),b=rows[1].getBoundingClientRect();return {height:a.height,gap:b.top-a.bottom};");
    check("compact-rows-are-28px-and-adjacent",dense.height===28&&Math.abs(dense.gap)<0.1);
    const nativeCount=(await driver.command("/window/handles")).length;
    await chooseSidebarTaskAction({ui,wait},visibleRecent.taskId,"beside");
    await wait(()=>ui.element(testId("task-compare-dialog")),"explicit in-workbench side-by-side choice");
    check("explicit-split-choice-keeps-native-window-count",(await driver.command("/window/handles")).length===nativeCount);
    await ui.key("\uE00C");
    await wait(()=>ui.read("return !$visible('[data-testid=task-compare-dialog]');"),"dismiss comparison choice");
    await ui.pointer('[data-testid=sidebar-projects] h2 button');
    await ui.pointer('[data-testid=sidebar-project][data-project-id="'+fixture.archiveProjectId+'"]');
    await writeFile(join(directory,"sidebar-picker.png"),Buffer.from(await driver.command("/screenshot"),"base64"));
    const size=await setWindowContentSize(driver,790,700,signal);
    const presentation=await ui.read("const root=$visible('[data-testid=app-root]');return {width:innerWidth,rail:root.dataset.sidebarCollapsed,auto:root.dataset.sidebarAutoCollapsed};");
    await writeFile(join(directory,"sidebar-viewport.json"),JSON.stringify({size,presentation}));
    if(presentation.width>=860&&presentation.rail!=="true") await ui.pointer(testId("sidebar-toggle"));
    await wait(()=>ui.read("return $visible('[data-testid=app-root]')?.dataset.sidebarCollapsed==='true';"),"real compact rail before selection");
    await ui.pointer(testId("nav-tasks"));
    const narrowRow=await wait(()=>ui.element('[role=dialog] [data-testid=sidebar-recent] [data-testid=task-entry]'),"compact rail picker");
    check("compact-picker-conversation-uses-full-width",await fullRowWidth(ui,'[role=dialog] [data-testid=sidebar-recent] [data-testid=task-entry]'));
    await ui.pointer(narrowRow);
    check("compact-picker-opens-in-current-workbench",await ui.read("return !!$visible('[data-testid=task-conversation]')&&!$visible('[data-testid=sidebar-live-tasks]');"));
    return {...result,nonzeroBefore:visibleRecent.scroll,presentation,tip,dense,links,checks};
  } catch (error) {
    await Promise.allSettled([
      driver.command("/screenshot").then(png=>writeFile(join(directory,"sidebar-picker-failure.png"),Buffer.from(png,"base64"))),
      writeFile(join(directory,"sidebar-picker-failure.json"),JSON.stringify({checks,error:String(error)})),
    ]);
    throw error;
  }
}

/** Real pointer/keyboard proof for the complete, locally organized sidebar. */
export async function verifySidebarDisclosureStability(context) {
  const { ui, driver, wait, check, capture, signal } = context;
  await ui.navigate("overview");
  await setWindowContentSize(driver, 1360, 680, signal);
  const measure = () => ui.read(`
    const list=$visible('[data-testid=sidebar-live-tasks]'),sidebar=$visible('.shell-sidebar'),main=$visible('.shell-main'),lead=$visible('.shell-band-lead'),separator=$visible('[data-testid=sidebar-resize]');
    if(!list||!sidebar||!main||!lead||!separator)return null;
    const rect=e=>{const r=e.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height};};
    const hit=e=>{const r=e.getBoundingClientRect(),h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return h===e||e.contains(h);};
    return {sidebar:rect(sidebar),main:rect(main),lead:rect(lead),separator:rect(separator),separatorReachable:hit(separator),
      list:{...rect(list),scrollTop:list.scrollTop,clientHeight:list.clientHeight,scrollHeight:list.scrollHeight},
      taskIds:[...list.querySelectorAll('[data-testid=task-entry]')].filter($isRendered).map(e=>e.dataset.taskId),
      projectIds:[...list.querySelectorAll('[data-testid=sidebar-project]')].filter($isRendered).map(e=>e.dataset.projectId),
      recentIds:[...list.querySelectorAll('[data-testid=sidebar-recent] [data-testid=task-entry]')].map(e=>e.dataset.taskId),
      pinnedIds:[...list.querySelectorAll('[data-testid=sidebar-pinned] [data-testid=task-entry]')].map(e=>e.dataset.taskId),
      groups:[...list.querySelectorAll('.shell-conversation-group')].map(e=>e.dataset.testid),
      stored:JSON.parse(localStorage.getItem('sovereign.ui.sidebar.v1')??'null'),innerWidth,innerHeight};
  `);
  const closed=await measure();
  await ui.pointer(testId("shell-menu"));
  check("short-window-app-menu-contains-secondary-surfaces",
    await ui.read("return ['nav-overview','nav-approvals','sidebar-all-conversations','nav-developer-toggle','enter-simple','nav-settings'].every(id=>$visible('[data-testid='+id+']'));"));
  await ui.pointer(testId("nav-developer-toggle"));
  check("five-existing-developer-tools-live-in-app-menu",
    await ui.read("return ['terminal','python','browser','computer','workflows'].every(id=>$visible('[data-testid=nav-'+id+']'));"));
  await ui.pointer(testId("nav-terminal"));
  await ui.navigate("overview");
  await ui.wheel(testId("sidebar-live-tasks"), 600);
  const scrolled=await wait(async()=>{const v=await measure();return v.list.scrollTop>0?v:null;},"independent sidebar history scroll");
  check("short-window-navigating-does-not-resize-sidebar",Math.abs(scrolled.sidebar.width-closed.sidebar.width)<1);
  await ui.wheel(testId("sidebar-live-tasks"), -10000);
  await wait(async () => (await measure()).list.scrollTop === 0, "sidebar list returns to top");
  const start = await measure();
  requireValue(start.separatorReachable, "The sidebar resize edge must be pointer reachable.");
  const x=start.separator.left+start.separator.width/2,y=start.separator.top+start.separator.height/2;
  try {
    await driver.command("/actions","POST",{actions:[{type:"pointer",id:"acceptance-sidebar-resize",parameters:{pointerType:"mouse"},actions:[
      {type:"pointerMove",duration:0,origin:"viewport",x:Math.round(x),y:Math.round(y)},
      {type:"pointerDown",button:0},{type:"pointerMove",duration:250,origin:"viewport",x:Math.round(x+64),y:Math.round(y)},
      {type:"pointerUp",button:0},
    ]}]});
  } finally { await driver.command("/actions","DELETE").catch(()=>undefined); }
  const dragged = await wait(async () => { const value=await measure();return value.stored?.width===start.sidebar.width+64?value:null; }, "native sidebar drag is saved locally");
  check("sidebar-pointer-resize-keeps-titlebar-aligned", Math.abs(dragged.sidebar.width-start.sidebar.width-64)<=1/64 &&
    Math.abs(dragged.lead.right-dragged.sidebar.right)<=1/64);
  await ui.keys(await ui.element(testId("sidebar-resize")), "\uE010");
  await wait(async () => (await measure()).stored?.width===400, "keyboard sidebar maximum");
  await setWindowContentSize(driver,1040,680,signal);
  const narrow=await measure();
  check("sidebar-resize-clamps-narrow-content-without-overwriting-preference", narrow.stored.width===400 &&
    Math.abs(narrow.sidebar.width-Math.min(400,Math.max(200,narrow.innerWidth-760)))<=1/64 &&
    narrow.main.width>=Math.min(760,narrow.innerWidth-200)-1/64 &&
    Math.abs(narrow.lead.right-narrow.sidebar.right)<=1/64);
  await setWindowContentSize(driver,1360,860,signal);
  await ui.keys(await ui.element(testId("sidebar-resize")), "\uE011"+"\uE014".repeat(6));
  await wait(async () => (await measure()).stored?.width===248, "restore default sidebar width with keyboard");
  const beforePin=await measure(),taskId=beforePin.recentIds[0];
  requireValue(typeof taskId==="string"&&beforePin.pinnedIds.length===0,"Sidebar pin proof requires one owned unpinned conversation.");
  const menu='[data-testid=sidebar-conversation-menu][data-conversation-id="'+taskId+'"]';
  const pinAction=async()=> {
    await ui.hover('[data-testid=task-entry][data-task-id="'+taskId+'"]');
    await ui.pointer(menu);
    const item=await wait(()=>ui.read("return $allVisible('[role=menuitem]').find(item=>item.dataset.key==='pin')??null;"),"the conversation pin menu");
    await ui.pointer(item);
    await wait(()=>ui.read("return !$visible('[role=menu]');"),"conversation pin menu dismissed");
  };
  await pinAction();
  const pinned=await wait(async()=>{const v=await measure();return v.pinnedIds.includes(taskId)?v:null;},"native local pin");
  check("sidebar-local-pin-is-persistent-and-not-duplicated", pinned.stored.pinnedTaskIds.includes(taskId) &&
    !pinned.recentIds.includes(taskId) && pinned.taskIds.filter(id=>id===taskId).length===1 &&
    pinned.taskIds.length===beforePin.taskIds.length);
  await ui.navigate("settings");await ui.navigate("overview");
  check("sidebar-pin-survives-route-navigation",(await measure()).pinnedIds.includes(taskId));
  await pinAction();
  const unpinned=await wait(async()=>{const v=await measure();return v.pinnedIds.length===0?v:null;},"native unpin");
  check("sidebar-unpin-retains-complete-recent-history", unpinned.recentIds.includes(taskId) &&
    unpinned.taskIds.length===beforePin.taskIds.length && new Set(unpinned.taskIds).size===unpinned.taskIds.length);
  await ui.pointer('[data-testid=sidebar-projects] h2 button');
  const projectId=(await measure()).projectIds[0];
  requireValue(typeof projectId==="string","Sidebar project proof requires an owned fixture project.");
  const project=await verifyProjectPicker(context,projectId);
  await ui.navigate("overview");
  const final=await measure();
  check("sidebar-three-groups-retain-all-recent-conversations",final.groups.join(",")==="sidebar-projects,sidebar-recent" &&
    final.taskIds.length===beforePin.taskIds.length && final.recentIds.includes(taskId));
  await capture("sidebar-navigation-pinned-projects-recent.png",{closed,scrolled,start,dragged,narrow,pinned,unpinned,project,final});
  return {closed,scrolled,dragged,narrow,pinned,unpinned,project,final};
}
