import { inspectLayout, readWebViewViewport, requireValue, samePath, setWindowContentSize, testId, windowContentMatches } from "./ui-acceptance-browser.mjs";
import { taskSelected } from "./ui-acceptance-conversation.mjs";
import { verifyPlanInspector } from "./ui-acceptance-inspector.mjs";
import { verifyAllRuns } from "./ui-acceptance-task-browser.mjs";
import { verifySettingsFooter } from "./ui-acceptance-settings-footer.mjs";
import { observeModeBeforeResize } from "./ui-acceptance-activity.mjs";

export async function setPreferences(context, {language,theme,scale="1",reducedMotion}) {
  const {ui,wait,check}=context;
  const waitPreviewReady=()=>wait(() => ui.read(`
    const dirty=$visible('[data-testid=preferences-dirty]')?.dataset.dirty;
    const save=$visible('[data-testid=preferences-save]');
    return dirty==='false'||(dirty==='true'&&!!save&&!save.disabled&&save.getAttribute('aria-disabled')!=='true');
  `),"preferences preview ready for save");
  await ui.navigate("settings");
  await ui.pointer(testId("settings-tab-appearance"));
  for (const [id,value] of [["locale-select",language],["theme-select",theme],["ui-scale-select",scale]]) {
    if (value === undefined) continue;
    if (id === "ui-scale-select" && !(await ui.element(testId(id)))) {
      // Disclosure mounts these controls only after its real expansion action.
      const trigger = await ui.read(`const matches=$allVisible('button[aria-controls][aria-expanded="false"]').filter(e=>["More display options","更多显示选项"].includes(e.textContent.trim()));return matches.length===1?matches[0]:null;`);
      requireValue(trigger, "The display-options disclosure trigger is unavailable.");
      await ui.pointer(trigger);
      await wait(() => ui.element(testId(id)), "expanded display options");
    }
    await wait(() => ui.read("const e=$visible(arguments[0]);return e?.tagName==='BUTTON'&&e.disabled===false&&e.getAttribute('aria-disabled')!=='true';",testId(id)),`available preference control ${id}`);
    await ui.choose(testId(id), value);
  }
  if (reducedMotion !== undefined) {
    requireValue(typeof reducedMotion==="boolean","The reduced-motion preference must be a boolean.");
    const readSwitch=()=>ui.read(`
      const matches=[...document.querySelectorAll('[data-testid=reduced-motion-switch]')];
      const input=matches.length===1?matches[0]:null;
      if(input?.tagName!=='INPUT'||input.type!=='checkbox'||input.getAttribute('role')!=='switch'||
        input.disabled!==false||input.getAttribute('aria-disabled')==='true')return null;
      const labels=[...input.labels??[]],label=labels.length===1?labels[0]:null;
      if(label?.tagName!=='LABEL'||label.control!==input||
        !(label.contains(input)||(input.id&&label.htmlFor===input.id))||!$isRendered(label))return null;
      const style=getComputedStyle(label);
      return style.visibility==='visible'&&Number(style.opacity)>0?{checked:input.checked,label}:null;
    `);
    const selected=await readSwitch();
    requireValue(selected,"The unique enabled reduced-motion input and associated label are unavailable.");
    if (selected.checked !== reducedMotion) {
      await waitPreviewReady();
      const current=await readSwitch();
      requireValue(current,"The reduced-motion input or its associated label changed before pointer input.");
      if(current.checked!==reducedMotion)await ui.pointer(current.label);
      await wait(async()=>{
        const value=await readSwitch();
        requireValue(value,"The reduced-motion input or its associated label is unavailable after pointer input.");
        return value.checked===reducedMotion;
      },"real reduced-motion checked state");
    }
  }
  await waitPreviewReady();
  const didSave=await ui.read("const e=$visible('[data-testid=preferences-save]');return !!e&&!e.disabled&&e.getAttribute('aria-disabled')!=='true';");
  if(didSave)await ui.pointer(testId("preferences-save"));
  await wait(() => ui.read(`
    const value=JSON.parse(localStorage.getItem('sovereign.ui.settings.v1')??'null');
    return document.documentElement.lang===arguments[0]&&document.documentElement.dataset.theme===arguments[1]&&
      value?.uiScale===Number(arguments[2])&&(arguments[3]===null||value?.reducedMotion===arguments[3])&&
      $visible('[data-testid=preferences-dirty]')?.dataset.dirty==='false';`, language,theme,scale,reducedMotion??null), "saved locale/theme/UI scale/reduced-motion preferences");
  if(didSave&&!context.savedFeedbackVerified) {
    const feedback=await wait(()=>ui.read(
      "const e=$visible('.settings-feedback-success'),save=$visible('[data-testid=preferences-save]'),r=e?.getBoundingClientRect(),b=save?.getBoundingClientRect();return e&&r&&b?{position:getComputedStyle(e).position,text:e.textContent,height:r.height,overlap:Math.min(r.right,b.right)-Math.max(r.left,b.left)>1&&Math.min(r.bottom,b.bottom)-Math.max(r.top,b.top)>1}:null;"),
      "real compact saved-preference feedback",2000);
    check("settings-saved-feedback-is-in-flow",feedback.position==="static"&&!feedback.overlap&&feedback.height>0&&feedback.height<=48);
    await wait(()=>ui.read("return !$visible('.settings-feedback-success');"),"saved-preference feedback expires",6500);
    check("settings-saved-feedback-disappears",true);
    context.savedFeedbackVerified=true;
  }
}

async function assertPage({driver,ui,check,capture}, name) {
  const layout=await inspectLayout(driver,ui);
  const sidebarValid=layout.sidebarGeometry?.measurementValid===true&&(!layout.sidebarGeometry.applicable||layout.sidebarGeometry.allRowsFit===true);
  if(layout.overflow||layout.visibleNativeSelects!==0||layout.visibleNativeDetails!==0||layout.customSelectGeometryAllFit!==true||!sidebarValid) {
    await capture(`${name}-layout-failure.png`,{layout});
  }
  check(`${name}-layout`, !layout.overflow&&layout.visibleNativeSelects===0&&layout.visibleNativeDetails===0);
  check(`${name}-custom-select-label-geometry`,layout.customSelectGeometryAllFit===true);
  check(`${name}-sidebar-measurement`,layout.sidebarGeometry?.measurementValid===true);
  if(layout.sidebarGeometry.applicable)check(`${name}-sidebar-row-containment`,layout.sidebarGeometry.allRowsFit===true);
  const content=await ui.read("const e=$visible('[data-testid=route-content]');return {meaningful:!!e&&e.textContent.trim().length>0,overlay:$allVisible('vite-error-overlay,nextjs-portal,[data-vite-error-overlay]').length};");
  check(`${name}-meaningful-content`, content.meaningful&&content.overlay===0);
  return layout;
}

async function openConversation(context, live, homeEntry) {
  const {ui,wait}=context;
  await ui.navigate("overview");
  await wait(() => ui.element(homeEntry), "live overview task");
  await ui.pointer(homeEntry);
  await wait(() => taskSelected(ui,live.id), "selected matrix conversation");
}

export async function verifyFullMatrix(context, {live,draft,homeEntry}) {
  const {driver,ui,wait,check,capture,signal}=context;
  const observations=[];
  for (const language of ["en","zh-CN"]) for (const theme of ["light","dark"]) for (const [width,height] of [[1040,680],[1360,860]]) {
    const name=`full-${language.toLowerCase()}-${theme}-content-${width}x${height}`;
    // Every combination is checked. Four complementary contexts retain every page for review.
    const capturePages=(theme==="light"&&width===1360)||(theme==="dark"&&width===1040);
    await setWindowContentSize(driver,width,height,signal);
    await setPreferences(context,{language,theme});
    await ui.navigate("overview");
    const aboveFold=await ui.read(`
      const measure=e=>{
        const r=e?.getBoundingClientRect(),rendered=$isRendered(e);
        const within=rendered&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight;
        const hit=within?document.elementFromPoint(r.left+r.width/2,r.top+r.height/2):null;
        return {rect:r?{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height}:null,
          within,reachable:within&&(hit===e||e.contains(hit))};
      };
      const page=$visible('[data-testid=overview-page]');
      // Narrow Overview deliberately puts its compact summary before current work.
      // The full detail rail follows the potentially long attention list.
      const region=[...page.querySelectorAll('[data-testid=connection-summary]')].find($isRendered)
        ??page.querySelector('[data-testid=overview-connections]');
      const controls=["chatgpt","gemini"].map(id=>{
        const matches=[...region?.querySelectorAll('[data-connection-config]')??[]].filter(e=>e.dataset.connectionConfig===id);
        return {id,count:matches.length,...measure(matches[0])};
      });
      const workspace=region?.querySelector('[data-testid=overview-manage-workspace]');
      controls.push({id:"workspace",count:workspace?1:0,...measure(workspace)});
      const connectionRegion=measure(region),task=page.querySelector(arguments[0]);
      const currentTask={id:task?.dataset.taskId??null,...measure(task)};
      return {connectionRegion:{kind:region?.dataset.testid??null,...connectionRegion},controls,currentTask,
        connections:connectionRegion.within&&controls.every(c=>c.count===1&&c.reachable),
        tasks:currentTask.id===arguments[1]&&currentTask.reachable};`,homeEntry,live.id);
    check(`${name}-overview-first-screen`,aboveFold.connections&&aboveFold.tasks);
    const overview=await assertPage(context,`${name}-overview`);
    await capture(`${name}-overview.png`,{layout:overview,aboveFold});
    await ui.pointer(homeEntry);
    await wait(() => taskSelected(ui,live.id),"matrix task selection");
    const layout=await assertPage(context,name);
    check(`${name}-native-content`,windowContentMatches(layout.nativeWindow,width,height));
    const conversation=await ui.read(`
      const area=$visible('[data-testid=route-content]')?.getBoundingClientRect();
      const list=$visible('[data-testid=message-list]');
      const region=list?.closest('[data-testid=scroll-region][data-region=conversation]');
      const flow=region?.getBoundingClientRect(),composer=$visible('[data-testid=message-composer]')?.getBoundingClientRect();
      const input=$visible('[data-testid=message-input]');
      return {draft:input?.value,flowHeight:flow?.height,flowSource:region?.dataset.region??null,
        composerHeight:composer?.height,usableHeight:area?.height,
        composerReachable:!!composer&&composer.top>=0&&composer.bottom<=innerHeight,
        flowAboveComposer:!!flow&&!!composer&&flow.bottom<=composer.top+2};`);
    const statusText=await ui.read("return $visible('[data-testid=task-status-line]')?.textContent??null;");
    check(`${name}-status-has-no-leading-separator`,typeof statusText==="string"&&statusText.trim().length>0&&!/^[·•]/u.test(statusText.trim()));
    if(language==="zh-CN")check(`${name}-built-in-presence-is-localized`,!/Agent online|Agent offline|Agent stale|Waiting for you/u.test(statusText));
    check(`${name}-conversation-space`,conversation.flowSource==="conversation"&&conversation.draft===draft&&conversation.composerReachable&&conversation.flowAboveComposer&&(conversation.flowHeight+conversation.composerHeight)/conversation.usableHeight>=0.75);
    await capture(`${name}-tasks.png`,{layout,conversation});
    const inspector=await verifyPlanInspector(context,{task:live,draft,name,captureState:capturePages,escape:theme==="dark"});
    const pages=await verifyPageCoverage(context,{name,capturePages});
    observations.push({language,theme,requestedWindowContent:{width,height},overview,layout,conversation,inspector,pages});
    await openConversation(context,live,homeEntry);
  }
  return observations;
}

export async function verifySimpleMatrix(context, {live,draft,homeEntry,alternativeTaskId}) {
  const {driver,ui,wait,check,capture,signal}=context;
  const observations=[];
  for (const [language,theme,width,height] of [["en","light",480,720],["zh-CN","dark",480,720],["en","dark",360,560],["zh-CN","light",360,560]]) {
    await setWindowContentSize(driver,1040,680,signal);
    await setPreferences(context,{language,theme});
    await openConversation(context,live,homeEntry);
    const fullNative=await driver.readNativeWindow();
    const fullViewport=await readWebViewViewport(driver);
    const modeOrder=await observeModeBeforeResize(context,`simple-${language}-${width}`,()=>ui.menuAction("enter-simple"));
    await wait(() => ui.read("return $visible('[data-testid=app-root]')?.dataset.uiMode==='simple';"),"Simple mode");
    await setWindowContentSize(driver,width,height,signal);
    if (!(await taskSelected(ui,live.id))) {
      await ui.pointer(`${testId("task-entry")}[data-task-id="${live.id}"]`);
      await wait(() => taskSelected(ui,live.id),"Simple exact conversation");
    }
    check(`simple-preserved-draft-${language}-${width}`,await ui.read("return $visible('[data-testid=message-input]')?.value===arguments[0];",draft));
    const picker=await ui.read(
      "const e=$visible('[data-testid=companion-task-select]'),v=e?.querySelector('.sv-select-value'),r=e?.getBoundingClientRect(),t=v?.getBoundingClientRect(),counts=$visible('[data-testid=companion-task-counts]');return e&&r&&t?{title:v.textContent,selected:e.dataset.value,rect:{left:r.left,right:r.right,top:r.top,bottom:r.bottom},titleWidth:t.width,width:innerWidth,height:innerHeight,counts:counts?.textContent}:null;");
    check("simple-task-name-visible-"+language+"-"+width,picker?.selected===live.id&&picker.title.includes(live.title)&&
      picker.titleWidth>24&&picker.rect.left>=0&&picker.rect.right<=picker.width&&picker.rect.top>=0&&picker.rect.bottom<=picker.height);
    check("simple-shared-current-attention-counts-"+language+"-"+width,JSON.stringify(picker.counts.match(/\d+/gu))===JSON.stringify(["1","1"]));
    requireValue(typeof alternativeTaskId==="string"&&alternativeTaskId!==live.id,"Companion task switching requires its other recent attention fixture.");
    const scopeBefore=await ui.control("state.get");
    await ui.choose(testId("companion-task-select"),alternativeTaskId);
    await wait(()=>taskSelected(ui,alternativeTaskId),"native Companion switches to the exact attention task");
    await ui.choose(testId("companion-task-select"),live.id);
    await wait(()=>taskSelected(ui,live.id),"native Companion returns to the original task");
    const scopeAfter=await ui.control("state.get");
    check("simple-picker-keeps-execution-workspace-"+language+"-"+width,samePath(scopeBefore.workspaceRoot,scopeAfter.workspaceRoot)&&
      scopeBefore.activeDesktopWorkspace?.id===scopeAfter.activeDesktopWorkspace?.id&&scopeBefore.permissionProfile===scopeAfter.permissionProfile);
    check("simple-picker-switch-reopen-"+language+"-"+width,await ui.read("return $visible('[data-testid=message-input]')?.value===arguments[0];",draft));
    const layout=await assertPage(context,`simple-${language}-${theme}-${width}`);
    check(`simple-native-content-${language}-${width}`,windowContentMatches(layout.nativeWindow,width,height));
    check(`simple-single-column-${language}-${width}`,await ui.read("const e=$visible('[data-testid=message-composer]'),r=e?.getBoundingClientRect();return !!r&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth;"));
    await capture(`simple-${language.toLowerCase()}-${theme}-content-${width}x${height}.png`,{layout});
    // Companion opens its bordered Plan dock by clicking the control.
    const inspector=await verifyPlanInspector(context,{task:live,draft,name:`simple-${language.toLowerCase()}-${theme}-${width}`,captureState:width===360,escape:theme==="dark"});
    await ui.pointer(testId("exit-simple"));
    await wait(() => ui.read("return $visible('[data-testid=app-root]')?.dataset.uiMode==='full';"),"Full mode restoration");
    const sameFullClient=value=>["x","y","width","height"].every(key=>value.physicalClientBounds[key]===fullNative.physicalClientBounds[key]);
    const restoredNative=await wait(async()=>{
      const value=await driver.readNativeWindow();
      requireValue(value.windowId===fullNative.windowId&&value.processId===fullNative.processId&&
        value.dpi===fullNative.dpi&&value.clientUnit===fullNative.clientUnit,"Full restoration changed the owned HWND, process, DPI or client unit.");
      return value.visible&&!value.minimized&&value.maximized===fullNative.maximized&&sameFullClient(value)?value:null;
    },"exact Full native client restoration");
    const restoredViewport=await readWebViewViewport(driver);
    check(`full-size-restored-${language}-${width}`,sameFullClient(restoredNative));
    await wait(() => taskSelected(ui,live.id),"Full task restored");
    check(`full-draft-restored-${language}-${width}`,await ui.read("return $visible('[data-testid=message-input]')?.value===arguments[0];",draft));
    observations.push({language,theme,requestedWindowContent:{width,height},layout,modeOrder,picker,
      fullRestoration:{nativeBefore:fullNative,nativeAfter:restoredNative,webviewViewport:{before:fullViewport,after:restoredViewport}},inspector});
  }
  return observations;
}

async function readTabPanels(ui,spec) {
  return ui.read(`
    const spec=arguments[0];
    // inert is an interaction contract, not proof that a panel stopped painting.
    const measure=e=>{
      if(!e)return {present:false,rect:null,rectCount:0,hasLayout:false,painted:false,display:null,visibility:null,opacity:null};
      const r=e.getBoundingClientRect(),s=getComputedStyle(e),rectCount=e.getClientRects().length;
      let ancestorsPaint=true;
      for(let p=e;p;p=p.parentElement){
        const c=getComputedStyle(p),opacity=Number(c.opacity);
        if(c.display==='none'||c.visibility==='hidden'||c.visibility==='collapse'||!Number.isFinite(opacity)||opacity<=0)ancestorsPaint=false;
      }
      const hasLayout=rectCount>0&&r.width>0&&r.height>0;
      return {present:true,rect:{x:r.x,y:r.y,left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height},
        rectCount,hasLayout,painted:hasLayout&&ancestorsPaint,display:s.display,visibility:s.visibility,opacity:s.opacity,
        hidden:e.hidden===true,inert:e.inert===true,dataInert:e.getAttribute('data-inert')};
    };
    const regions=[...document.querySelectorAll('[data-testid=route-content]')].filter(e=>e.dataset.route===spec.route&&measure(e).painted);
    const region=regions.length===1?regions[0]:null,page=region?.querySelector(spec.route==='settings'?'[data-testid=settings-page]':'.approvals-page');
    const roots=[...page?.children??[]].filter(e=>e.classList.contains('sv-tabs')),root=roots.length===1?roots[0]:null;
    const tabs=[...root?.querySelectorAll('[role=tab]')??[]].filter(e=>e.closest('.sv-tabs')===root);
    const panels=[...root?.children??[]].filter(e=>e.classList.contains('sv-tabpanel'));
    const requested=tabs.find(e=>e.dataset.testid===spec.tabTestId),selected=tabs.filter(e=>e.getAttribute('aria-selected')==='true');
    const controls=requested?.getAttribute('aria-controls'),target=controls?document.getElementById(controls):null;
    const panelStates=panels.map((e,index)=>({index,id:e.id,role:e.getAttribute('role'),labelledBy:e.getAttribute('aria-labelledby'),selected:e===target,...measure(e)}));
    const selectedState=panelStates.find(e=>e.selected);
    const selection=regions.length===1&&roots.length===1&&tabs.length===spec.panelCount&&panels.length===spec.panelCount&&
      selected.length===1&&selected[0]===requested&&measure(requested).painted&&panels.includes(target)&&
      target.getAttribute('role')==='tabpanel'&&(target.getAttribute('aria-labelledby')??'').split(/\\s+/).includes(requested.id);
    const exclusivelyVisible=selection&&selectedState.painted&&!selectedState.inert&&panelStates.filter(e=>!e.selected).every(e=>
      e.display==='none'&&e.rectCount===0&&e.rect.width===0&&e.rect.height===0);
    const find=selector=>target?.querySelector(selector)??null;
    const control=selector=>{const e=find(selector);return {tag:e?.tagName??null,...measure(e)};};
    const textMatch=(selector,text)=>[...target?.querySelectorAll(selector)??[]].filter(e=>e.textContent.trim()===text&&measure(e).painted);
    const zh=document.documentElement.lang==='zh-CN',localeKnown=zh||document.documentElement.lang==='en';
    let content={kind:spec.section,ready:false};
    if(spec.route==='settings'&&spec.section==='appearance'){
      const locale=control('[data-testid=locale-select]'),theme=control('[data-testid=theme-select]');
      content={kind:spec.section,ready:locale.tag==='BUTTON'&&locale.painted&&theme.tag==='BUTTON'&&theme.painted,locale,theme};
    }else if(spec.route==='settings'&&spec.section==='security'){
      const scope=find('[data-testid=permission-scope]'),group=scope?.querySelector('[role=radiogroup]');
      const radios=[...group?.querySelectorAll('input[type=radio]')??[]],values=radios.map(e=>e.value).sort();
      const apply=control('[data-testid=permissions-apply]'),scopeState=measure(scope),groupState=measure(group);
      content={kind:spec.section,ready:scopeState.painted&&groupState.painted&&apply.tag==='BUTTON'&&apply.painted&&
        JSON.stringify(values)===JSON.stringify(['bypass','consequential','observe','workspace'])&&radios.filter(e=>e.checked).length===1,
        scope:scopeState,radioGroup:groupState,radioValues:values,checkedCount:radios.filter(e=>e.checked).length,apply};
    }else if(spec.route==='settings'&&spec.section==='diagnostics'){
      const titles=textMatch('.sv-setting-title',zh?'状态刷新频率':'Status refresh frequency'),title=titles.length===1?titles[0]:null;
      const row=title?.closest('.sv-setting-row'),trigger=row?.querySelector('.sv-select-trigger'),triggerState=measure(trigger);
      content={kind:spec.section,ready:localeKnown&&titles.length===1&&trigger?.tagName==='BUTTON'&&triggerState.painted,
        titleMatches:titles.length,title:measure(title),refreshControl:triggerState};
    }else if(spec.route==='approvals'&&spec.section==='pending'){
      const entries=[...target?.querySelectorAll('[data-testid=approval-entry]')??[]].filter(e=>measure(e).painted);
      const ids=entries.map(e=>e.dataset.requestId).sort(),expected=[...spec.expectedIds].sort();
      const heading=textMatch('.approvals-section-title',zh?'等待处理':'Waiting for a decision');
      const empty=textMatch('.sv-empty-title',zh?'暂无待审批请求':'No pending approvals');
      content={kind:spec.section,ready:localeKnown&&heading.length===1&&JSON.stringify(ids)===JSON.stringify(expected)&&
        (expected.length>0||empty.length===1),entryIds:ids,expectedIds:expected,headingMatches:heading.length,emptyStateMatches:empty.length};
    }else if(spec.route==='approvals'&&spec.section==='audit'){
      const search=control('[data-testid=audit-search]'),outcome=control('[data-testid=audit-outcome]');
      const rows=[...target?.querySelectorAll('[data-testid=audit-entry]')??[]].filter(e=>measure(e).painted);
      const ids=rows.map(e=>e.dataset.receiptId),matchedIds=ids.filter(id=>spec.expectedIds.includes(id));
      const empty=textMatch('.sv-empty-title',zh?'没有匹配回执':'No matching receipts');
      content={kind:spec.section,ready:localeKnown&&search.tag==='INPUT'&&search.painted&&outcome.tag==='BUTTON'&&outcome.painted&&
        (spec.expectedIds.length>0?matchedIds.length>0:ids.length===0&&empty.length===1),search,outcome,
        receiptIds:ids,matchingReceiptIds:matchedIds,expectedReceiptCount:spec.expectedIds.length,emptyStateMatches:empty.length};
    }
    return {route:spec.route,section:spec.section,tabTestId:spec.tabTestId,regionCount:regions.length,tabRootCount:roots.length,
      tabs:tabs.map(e=>({testId:e.dataset.testid,id:e.id,selected:e.getAttribute('aria-selected'),controls:e.getAttribute('aria-controls')})),
      controlledPanelId:controls??null,panelCount:panels.length,panels:panelStates,selection,exclusivelyVisible,content};
  `,spec);
}

async function assertTabPanel({ui,wait,check,capture},{name,route,section,expectedPendingIds=[]}) {
  const spec={route,section,tabTestId:`${route}-tab-${section}`,panelCount:route==="settings"?3:2,expectedIds:[]};
  let evidence=null;
  try {
    if(route==="approvals"){
      const records=await ui.control(section==="pending"?"approvals.list":"audit.list",section==="pending"?{}:{limit:100});
      requireValue(Array.isArray(records)&&records.every(record=>typeof record.id==="string"&&record.id.length>0),"Tab content requires authoritative fixture records.");
      spec.expectedIds=records.map(record=>record.id);
      if(section==="pending")requireValue(JSON.stringify([...spec.expectedIds].sort())===JSON.stringify([...expectedPendingIds].sort()),"The pending panel fixture queue changed.");
    }
    await wait(async()=>{evidence=await readTabPanels(ui,spec);return evidence.selection?evidence:null;},`${name} selected tab and linked panel`);
    check(`${name}-selected-tab`,evidence.selection);
    check(`${name}-exclusive-tab-panel`,evidence.exclusivelyVisible);
    await wait(async()=>{
      evidence=await readTabPanels(ui,spec);
      requireValue(evidence.selection&&evidence.exclusivelyVisible,"Selected tab or actual panel visibility changed while its content loaded.");
      return evidence.content.ready?evidence:null;
    },`${name} real panel content`);
    check(`${name}-tab-real-content`,evidence.content.ready);
    return evidence;
  }catch(error){
    if(evidence===null)evidence=await readTabPanels(ui,spec).catch(()=>null);
    await capture(`${name}-tab-panel-failure.png`,{tabPanels:evidence}).catch(()=>undefined);
    throw error;
  }
}

export async function verifyPageCoverage(context,{name,capturePages=false}) {
  const {ui,capture,check,wait}=context;
  const scopeBefore=await ui.control("state.get");
  const runsBefore=await ui.control("runs.list",{limit:100});
  const auditBefore=await ui.control("audit.list",{limit:100});
  requireValue(Array.isArray(runsBefore)&&Array.isArray(auditBefore),"Native page baseline is unavailable.");
  const pages=[];
  const inspect=async(route,part,selector,evidence)=>{
    if(selector) await wait(()=>ui.element(testId(selector)),`real ${route} ${part} content`);
    const key=`${name}-${route}${part?"-"+part:""}`,layout=await assertPage(context,key);
    pages.push({context:name,route,...(part?{section:part}:{}),layout,...(evidence?{evidence}:{})});
    if(capturePages)await capture(`${key}.png`,{layout,...(evidence?{evidence}:{})});
    return layout;
  };
  for (const section of ["appearance","security","diagnostics"]) {
    await ui.navigate("settings");
    await ui.pointer(testId(`settings-tab-${section}`));
    const tabPanels=await assertTabPanel(context,{name:`${name}-settings-${section}`,route:"settings",section});
    if(section==="appearance") {
      const switches=await ui.read(
        "return $allVisible('.sv-setting-row').filter(row=>row.querySelector('input[role=switch]')).map(row=>{const title=row.querySelector('.sv-setting-title'),labels=[...row.querySelectorAll('.sv-switch-text')];return {title:title?.textContent,titlePainted:$isRendered(title),labels:labels.map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return {text:e.textContent,hidden:e.classList.contains('sv-visually-hidden'),position:s.position,width:r.width,height:r.height,clipped:s.clip!=='auto'||s.clipPath!=='none'};})};});");
      check(name+"-switch-explanation-is-visible-once",switches.length>0&&switches.every(row=>row.titlePainted&&row.title?.length>0&&
        row.labels.length===1&&row.labels[0].text.length>0&&row.labels[0].hidden&&row.labels[0].position==="absolute"&&row.labels[0].clipped));
    }
    const settingsFooter=section==="appearance"&&name.startsWith("full-")?await verifySettingsFooter(context,{name,captureState:capturePages}):undefined;
    await inspect("settings",section,undefined,{tabPanels,...(settingsFooter?{settingsFooter}:{})});
  }
  for (const tab of ["pending","audit"]) {
    await ui.navigate("approvals");
    await ui.pointer(testId(`approvals-tab-${tab}`));
    const tabPanels=await assertTabPanel(context,{name:`${name}-approvals-${tab}`,route:"approvals",section:tab});
    await inspect("approvals",tab,undefined,{tabPanels});
  }
  const pendingApprovals=await ui.control("approvals.list");
  requireValue(Array.isArray(pendingApprovals)&&pendingApprovals.length===0,"Page coverage requires the empty isolated approval queue.");
  await ui.navigate("overview");
  check(`${name}-home-has-no-pending-approval-shortcut`,await ui.read("const route=$visible('[data-testid=route-content]'),page=route?.querySelector('[data-testid=overview-page]');return route?.dataset.route==='overview'&&$isRendered(page)&&page.querySelector('[data-testid=overview-pending-approvals]')===null;"));
  for (const page of ["terminal","python","browser","computer","workflows"]) {
    await ui.navigate(page);
    await inspect(page,"",`developer-${page}`);
  }
  await ui.navigate("tasks");
  await wait(()=>ui.element(testId("task-browser")),"real task browser");
  await ui.choose(testId("task-project-filter"),"all");
  await ui.choose(testId("task-status-filter"),"all");
  await ui.fill(testId("task-search"),"");
  const taskBrowserLayout=await inspect("tasks","browser","task-list");
  if(name.startsWith("full-")){
    const time=taskBrowserLayout.relativeTime,measured=time?.applicable===true&&time.measuredTimeCount>0;
    if(!measured||time.measurementValid!==true||time.pastDisplayedAsFuture!==0)await capture(name+"-tasks-relative-time-failure.png",{layout:taskBrowserLayout});
    requireValue(measured,"Full Task Browser requires real measured task times.");
    check(name+"-tasks-relative-time",time.measurementValid===true&&time.pastDisplayedAsFuture===0);
  }
  await verifyAllRuns(context,{name,expectedRuns:runsBefore,inspect});
  const runsAfter=await ui.control("runs.list",{limit:100});
  const scopeAfter=await ui.control("state.get");
  const auditAfter=await ui.control("audit.list",{limit:100});
  requireValue(Array.isArray(runsAfter)&&Array.isArray(auditAfter),"Native page readback is unavailable.");
  check(`${name}-navigation-kept-execution-scope`,samePath(scopeBefore.workspaceRoot,scopeAfter.workspaceRoot)&&scopeBefore.activeDesktopWorkspace?.id===scopeAfter.activeDesktopWorkspace?.id&&scopeBefore.permissionProfile===scopeAfter.permissionProfile&&scopeBefore.phase===scopeAfter.phase);
  check(`${name}-navigation-created-no-runs`,JSON.stringify(runsBefore.map(run=>run.id).sort())===JSON.stringify(runsAfter.map(run=>run.id).sort()));
  const previousId=auditBefore[0]?.id,previousIndex=previousId===undefined?-1:auditAfter.findIndex(receipt=>receipt.id===previousId);
  requireValue(previousId===undefined||previousIndex>=0,"Page audit history lost its verified baseline.");
  const fresh=previousId===undefined?auditAfter:auditAfter.slice(0,previousIndex);
  const operation=/^(?:terminal\.(?:exec|session\.(?:create|write|close|resize))|python\.exec|workflow\.start|runs\.cancel|browser\.(?:navigate|action|evaluate|session\.(?:create|close))|computer\.action|files\.(?:create|replace|replace_text|delete))$/u;
  check(`${name}-navigation-executed-no-tool-actions`,!fresh.some(receipt=>operation.test(receipt.toolName)));
  return pages;
}

/** This path requires the terminal fixture's actual, still-pending request. */
export async function verifyPendingApprovalNavigation({ui,wait,check,capture},{requestId}) {
  requireValue(typeof requestId==="string"&&requestId.length>0,"Pending approval navigation requires its owned request id.");
  await ui.navigate("approvals");
  await ui.pointer(testId("approvals-tab-audit"));
  await wait(()=>ui.read("const route=$visible('[data-testid=route-content]'),tab=route?.querySelector('[data-testid=approvals-tab-audit]');return route?.dataset.route==='approvals'&&$isRendered(tab)&&tab.getAttribute('aria-selected')==='true';"),"Audit tab before owned pending shortcut");
  const auditPanel=await assertTabPanel({ui,wait,check,capture},{name:"owned-pending-navigation-audit",route:"approvals",section:"audit"});
  await ui.navigate("overview");
  await wait(()=>ui.read(`
    const route=$visible('[data-testid=route-content]'),page=route?.querySelector('[data-testid=overview-page]');
    const entry=[...page?.querySelectorAll('[data-testid=approval-entry]')??[]].find(e=>e.dataset.requestId===arguments[0]);
    const shortcut=page?.querySelector('[data-testid=overview-pending-approvals]');
    return route?.dataset.route==='overview'&&$isRendered(page)&&$isRendered(entry)&&$isRendered(shortcut)&&
      !shortcut.disabled&&shortcut.getAttribute('aria-disabled')!=='true';
  `,requestId),"owned pending request and Home shortcut");
  await ui.pointer(testId("overview-pending-approvals"));
  await wait(()=>ui.read(`
    const route=$visible('[data-testid=route-content]'),tab=route?.querySelector('[data-testid=approvals-tab-pending]');
    const list=route?.querySelector('[data-testid=approval-list]');
    const entry=[...list?.querySelectorAll('[data-testid=approval-entry]')??[]].find(e=>e.dataset.requestId===arguments[0]);
    return route?.dataset.route==='approvals'&&$isRendered(tab)&&tab.getAttribute('aria-selected')==='true'&&
      $isRendered(entry)&&!entry.disabled&&entry.getAttribute('aria-disabled')!=='true';
  `,requestId),"Home shortcut opens Pending with the exact request");
  const pendingPanel=await assertTabPanel({ui,wait,check,capture},{name:"owned-pending-navigation-pending",route:"approvals",section:"pending",expectedPendingIds:[requestId]});
  const pending=await ui.control("approvals.list");
  check("home-pending-overrides-last-audit-tab",Array.isArray(pending)&&pending.length===1&&pending[0].id===requestId&&pending[0].phase==="active");
  const evidence={requestId,previousTab:"audit",destinationTab:"approvals",overviewRequestVisible:true,pendingRequestVisible:true,queueRequestIds:pending.map(request=>request.id),decisionSubmitted:false,tabPanels:{audit:auditPanel,pending:pendingPanel}};
  await capture("home-pending-overrides-last-audit-tab.png",{pendingNavigation:evidence});
  return evidence;
}

export async function verifyHighScale(context,{live,draft,homeEntry}) {
  const {driver,ui,wait,check,capture,signal}=context;
  await setWindowContentSize(driver,1040,680,signal);
  await setPreferences(context,{language:"zh-CN",theme:"dark",scale:"1"});
  const manualBefore=await ui.read("return JSON.parse(localStorage.getItem('sovereign.ui.settings.v1')??'null')?.sidebarCollapsed;");
  requireValue(typeof manualBefore==="boolean","Manual sidebar preference readback is unavailable.");
  await setPreferences(context,{language:"zh-CN",theme:"dark",scale:"1.5"});
  await openConversation(context,live,homeEntry);
  const layout=await assertPage(context,"high-scale-150");
  check("high-scale-150-real-preference",layout.webview.uiScaleSelection==="1.5"&&windowContentMatches(layout.nativeWindow,1040,680));
  check("high-scale-keeps-composer-and-draft",await ui.read("const e=$visible('[data-testid=message-input]'),r=e?.getBoundingClientRect();return e?.value===arguments[0]&&!!r&&r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight;",draft));
  const collapse=await ui.read("const e=$visible('[data-testid=app-root]');return {collapsed:e?.dataset.sidebarCollapsed,automatic:e?.dataset.sidebarAutoCollapsed,preference:e?.dataset.sidebarPreference,manual:JSON.parse(localStorage.getItem('sovereign.ui.settings.v1')??'null')?.sidebarCollapsed};");
  check("high-scale-auto-collapse-preserves-manual-preference",collapse.automatic==="true"&&collapse.collapsed==="true"&&collapse.preference===(manualBefore?"collapsed":"expanded")&&collapse.manual===manualBefore);
  await capture("tasks-zh-dark-scale-150.png",{layout,collapse,manualBefore});
  await setPreferences(context,{language:"zh-CN",theme:"dark",scale:"1",reducedMotion:true});
  await openConversation(context,live,homeEntry);
  await wait(() => ui.read("return $visible('[data-testid=message-input]')?.value===arguments[0];",draft),"draft after scale restoration");
  return {layout,collapse,manualBefore};
}

export async function verifyScrollbars(context) {
  const {ui,wait,check,capture}=context;
  const info=await ui.read(`
    const list=$visible('[data-testid=message-list]');
    let e=list;while(e&&!(e.scrollHeight>e.clientHeight+2&&/auto|scroll/.test(getComputedStyle(e).overflowY)))e=e.parentElement;
    return e?{element:e,top:e.scrollTop,width:getComputedStyle(e,'::-webkit-scrollbar').width,height:e.clientHeight,total:e.scrollHeight,region:e.dataset.region??null}:null;`);
  requireValue(info?.element,"Fixture messages did not produce a real scroll container.");
  check("message-scrollbar-six-pixels",info.width==="6px");
  await ui.wheel(info.element,-560);
  await wait(() => ui.read("return arguments[0].scrollTop<arguments[1]-1;",info.element,info.top),"native wheel scrolls message history");
  await ui.hover(info.element);
  const hovered=await wait(() => ui.read("const e=arguments[0],s=getComputedStyle(e,'::-webkit-scrollbar-thumb');return s.backgroundColor!=='rgba(0, 0, 0, 0)'&&s.backgroundColor!=='transparent'?{color:s.backgroundColor,width:getComputedStyle(e,'::-webkit-scrollbar').width,top:e.scrollTop}:null;",info.element),"visible custom scrollbar on hover");
  check("scrollbar-hover-visible",hovered.width==="6px");
  await capture("conversation-scrollbar-hover.png",{scrollbar:{width:hovered.width,thumbColor:hovered.color,scrollTop:hovered.top}});
  await ui.wheel(info.element,4000);
  await wait(() => ui.read("const e=arguments[0];return e.scrollHeight-e.clientHeight-e.scrollTop<3;",info.element),"wheel restores conversation bottom");
  return {width:info.width,region:info.region,hovered,actualWheelInput:true};
}
