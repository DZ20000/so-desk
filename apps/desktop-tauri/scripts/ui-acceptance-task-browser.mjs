import { requireValue, testId } from "./ui-acceptance-browser.mjs";

/** A real wheel/read/open/back sequence; filters alone are not scroll restoration evidence. */
export async function verifyTaskBrowserScroll({ui,wait,check,capture}) {
  if(!await ui.element(testId("task-project-filter"))) {
    await ui.pointer(testId("task-more-filters"));
    await wait(()=>ui.element(testId("task-project-filter")),"explicit advanced browser filters");
  }
  await ui.choose(testId("task-project-filter"),"all");
  await ui.choose(testId("task-status-filter"),"all");
  await ui.fill(testId("task-search"),"");
  const organize=await ui.read(
    "const e=$visible('[data-testid=task-organize-start]'),r=e?.getBoundingClientRect();if(!e||!r)return null;const range=document.createRange();range.selectNodeContents(e);const lines=[...range.getClientRects()].filter(v=>v.width>0&&v.height>0);return {text:e.textContent.trim(),width:r.width,complete:lines.length>0&&lines.every(v=>v.left>=r.left&&v.right<=r.right&&v.top>=r.top&&v.bottom<=r.bottom)};");
  check("task-browser-organize-label-is-complete",organize?.width>0&&organize.complete&&["Organize","整理"].includes(organize.text));
  const selector='[data-testid="scroll-region"][data-region="task-list"]';
  const region=await wait(()=>ui.element(selector),"real task browser scroll region");
  await wait(()=>ui.read("return $visible('[data-testid=task-list]')?.getAttribute('aria-busy')==='false';"),"loaded task browser fixture");
  requireValue(await ui.read("const e=arguments[0];return e.scrollHeight>e.clientHeight+128&&/auto|scroll/.test(getComputedStyle(e).overflowY);",region),
    "The native task fixture must overflow the actual task browser.");
  await ui.wheel(region,440);
  let stableTop=null,stableSince=0;
  await wait(async()=>{
    const top=await ui.read("return $visible(arguments[0])?.scrollTop??null;",selector);
    if(!Number.isFinite(top)||top<=100)return false;
    if(top!==stableTop){stableTop=top;stableSince=performance.now();return false;}
    return performance.now()-stableSince>=200;
  },"settled native task browser wheel input");
  const before=await ui.read(`
    const region=$visible(arguments[0]),bounds=region?.getBoundingClientRect();
    if(!region||!bounds)return null;
    const entry=$allVisible('[data-testid=task-list] [data-testid=task-entry]').find(e=>{
      const r=e.getBoundingClientRect();
      if(r.top<bounds.top+2||r.bottom>Math.min(bounds.bottom,innerHeight)-2)return false;
      const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
      return hit===e||e.contains(hit);
    });
    return entry?{entry,taskId:entry.dataset.taskId,scrollTop:region.scrollTop,
      search:$visible('[data-testid=task-search]')?.value,project:$visible('[data-testid=task-project-filter]')?.dataset.value,
      status:$visible('[data-testid=task-status-filter]')?.dataset.value}:null;
  `,selector);
  requireValue(typeof before?.taskId==="string"&&before.taskId.length>0,"Scrolled task browser has no reachable real task row.");
  await ui.pointer(before.entry);
  await wait(()=>ui.read("return $visible('[data-testid=task-conversation]')?.dataset.taskId===arguments[0];",before.taskId),
    "selected task from the scrolled browser");
  await ui.navigate("tasks");
  await wait(()=>ui.element(testId("task-list")),"browser after conversation back");
  const after=await wait(()=>ui.read(`
    const region=$visible(arguments[0]);
    if(!region||Math.abs(region.scrollTop-arguments[1])>2)return null;
    return {scrollTop:region.scrollTop,search:$visible('[data-testid=task-search]')?.value,
      project:$visible('[data-testid=task-project-filter]')?.dataset.value,status:$visible('[data-testid=task-status-filter]')?.dataset.value};
  `,selector,before.scrollTop),"original native task browser scroll position");
  check("task-browser-restored-real-scroll",before.scrollTop>100&&Math.abs(after.scrollTop-before.scrollTop)<=2);
  check("task-browser-scroll-round-trip-kept-filters",after.search===before.search&&after.project===before.project&&after.status===before.status);
  const evidence={taskId:before.taskId,beforeScrollTop:before.scrollTop,afterScrollTop:after.scrollTop,
    actualWheelInput:true,exactTaskOpened:true,filtersPreserved:true};
  await capture("task-browser-scroll-restored.png",{browser:evidence});
  await ui.wheel(region,10000);
  const end=await wait(()=>ui.read(
    "const r=$visible(arguments[0]),f=$visible('[data-testid=task-browser-footer]');if(!r||r.scrollHeight-r.clientHeight-r.scrollTop>2||!f)return null;const row=[...r.querySelectorAll('[data-testid=task-entry]')].at(-1),card=row?.closest('.tasks-browser-item'),rr=r.getBoundingClientRect(),fr=f.getBoundingClientRect(),cr=card?.getBoundingClientRect(),br=row?.getBoundingClientRect();const hit=br?document.elementFromPoint(br.left+br.width/2,br.top+br.height/2):null;return {scrollTop:r.scrollTop,footer:{top:fr.top,bottom:fr.bottom,position:getComputedStyle(f).position},last:cr?{top:cr.top,bottom:cr.bottom}:null,viewport:{top:rr.top,bottom:Math.min(innerHeight,rr.bottom)},lastRowReachable:!!row&&(hit===row||row.contains(hit))};",selector),
    "last native task and inline footer reached by real wheel");
  check("task-browser-footer-does-not-cover-last-row",end.footer.position==="static"&&end.last&&
    end.last.bottom<=end.footer.top+1&&end.footer.bottom<=end.viewport.bottom+1&&end.lastRowReachable);
  evidence.footer=end;
  await capture("task-browser-last-row-and-footer.png",{browser:evidence});
  await ui.wheel(region,Math.round(before.scrollTop-end.scrollTop));
  await wait(()=>ui.read("return Math.abs(($visible(arguments[0])?.scrollTop??-10000)-arguments[1])<=2;",selector,before.scrollTop),
    "original browser scroll after footer reachability check");
  check("task-browser-footer-check-restores-scroll",true);
  return evidence;
}

/** Navigate the real Runs tab. An empty isolated profile is not fabricated run-detail coverage. */
export async function verifyAllRuns({ui,wait,check}, {name,expectedRuns,inspect}) {
  requireValue(Array.isArray(expectedRuns)&&expectedRuns.every(run=>typeof run.id==="string"&&typeof run.label==="string"),
    "Native run inventory is invalid.");
  const expectedIds=expectedRuns.map(run=>run.id).sort();
  await ui.pointer(testId("tasks-view-runs"));
  await wait(()=>ui.element(testId("all-runs")), "real All Runs entry");
  await ui.choose(testId("all-runs-project-filter"),"all");
  await ui.choose(testId("all-runs-status-filter"),"all");
  await ui.fill(testId("all-runs-search"),"");
  const listing=await wait(()=>ui.read(`
    const root=$visible('[data-testid=all-runs]'),list=root?.querySelector('[data-testid=all-runs-list]');
    const region=root?.querySelector('[data-testid=scroll-region][data-region=all-runs-list]');
    if(!list||list.getAttribute('aria-busy')!=='false'||!region)return null;
    const ids=[...list.querySelectorAll('button[data-run-id]')].map(row=>row.dataset.runId).sort();
    if(JSON.stringify(ids)!==JSON.stringify(arguments[0]))return null;
    return {recordIds:ids,realScrollRegion:region.dataset.region,
      selectedTab:$visible('[data-testid=tasks-view-runs]')?.getAttribute('aria-selected')};
  `,expectedIds),"native run inventory in the actual All Runs list");
  check(`${name}-runs-entry-and-inventory`,listing.selectedTab==="true"&&listing.realScrollRegion==="all-runs-list");
  const evidence={recordCount:expectedRuns.length,recordIds:listing.recordIds,source:"native-runs-list",
    detailCoverage:expectedRuns.length===0?"not-covered-empty-isolated-profile":"pending"};
  await inspect("tasks","all-runs","all-runs",evidence);
  if(expectedRuns.length>0) {
    const target=expectedRuns[0];
    const row=await ui.read("return $allVisible('[data-testid=all-runs-list] button[data-run-id]').find(e=>e.dataset.runId===arguments[0])??null;",target.id);
    requireValue(row,"An existing native run is missing its actual row.");
    await ui.pointer(row);
    await wait(()=>ui.read(`
      const root=$visible('[data-testid=all-runs-detail]'),body=root?.querySelector('section.tasks-run-detail');
      return root?.dataset.runId===arguments[0]&&body?.getAttribute('aria-label')===arguments[1];
    `,target.id,target.label),"exact native run detail");
    evidence.detailCoverage="actual-existing-run-opened";
    evidence.selectedRunId=target.id;
    await inspect("tasks","run-detail","all-runs-detail",{runId:target.id});
  }
  await ui.pointer(testId("tasks-view-tasks"));
  await wait(()=>ui.element(testId("task-browser")), "real return to Task Browser");
  check(`${name}-runs-returned-to-task-browser`,await ui.read("return $visible('[data-testid=tasks-view-tasks]')?.getAttribute('aria-selected')==='true'&&!!$visible('[data-testid=task-list]');"));
  return evidence;
}
