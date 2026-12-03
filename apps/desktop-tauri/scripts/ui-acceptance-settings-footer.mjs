import { requireValue } from "./ui-acceptance-browser.mjs";

const regionSelector='[data-testid="route-content"][data-route="settings"] [data-testid="scroll-region"][data-region="page-settings"]';

async function readFooter(ui) {
  return ui.read(String.raw`
    const root=$visible('[data-testid=app-root]'),region=$visible(arguments[0]);
    const tab=$visible('[data-testid=settings-tab-appearance]');
    const panel=tab?.getAttribute('aria-controls')?document.getElementById(tab.getAttribute('aria-controls')):null;
    const footers=[...panel?.querySelectorAll('.settings-footer')??[]].filter($isRendered),footer=footers[0];
    if(!region||!panel||footers.length!==1||!footer?.querySelector('[data-testid=preferences-save]'))return null;
    const rect=e=>{const r=e.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height};};
    const rr=rect(region),fr=rect(footer),rs=getComputedStyle(region),fs=getComputedStyle(footer),after=getComputedStyle(footer,'::after');
    const viewport={left:Math.max(0,rr.left+region.clientLeft),top:Math.max(0,rr.top+region.clientTop),
      right:Math.min(innerWidth,rr.left+region.clientLeft+region.clientWidth),bottom:Math.min(innerHeight,rr.top+region.clientTop+region.clientHeight)};
    const alpha=color=>{
      if(color==='transparent')return 0;
      const rgb=color.match(/^rgba?\(([^)]+)\)$/);
      if(rgb){const parts=rgb[1].split(/[,/\s]+/).filter(Boolean);return parts.length===3?1:parts.length===4?(parts[3].endsWith('%')?parseFloat(parts[3])/100:Number(parts[3])):null;}
      const modern=color.match(/^color\([^/]+(?:\/\s*([0-9.]+%?))?\)$/);
      return modern?(modern[1]===undefined?1:modern[1].endsWith('%')?parseFloat(modern[1])/100:Number(modern[1])):null;
    };
    let effectiveOpacity=1;
    for(let e=footer;e;e=e.parentElement)effectiveOpacity*=Number(getComputedStyle(e).opacity);
    const samples=(bounds,owner)=>{
      const positions=(start,end)=>{const inset=Math.min(0.5,(end-start)/4);return [start+inset,(start+end)/2,end-inset];};
      return positions(bounds.left,bounds.right).flatMap(x=>positions(bounds.top,bounds.bottom).map(y=>{
        const hit=document.elementFromPoint(x,y);
        return {x,y,owned:hit===owner||!!owner?.contains(hit),hitTag:hit?.tagName??null,hitTestId:hit?.dataset.testid??null};
      }));
    };
    const strip={left:Math.max(fr.left,viewport.left),right:Math.min(fr.right,viewport.right),top:fr.bottom,bottom:viewport.bottom};
    strip.width=strip.right-strip.left;strip.height=strip.bottom-strip.top;
    const stripSamples=strip.width>0&&strip.height>0?samples(strip,footer):[];
    const backgroundAlpha=alpha(fs.backgroundColor),extensionAlpha=alpha(after.backgroundColor);
    const opaque=backgroundAlpha===1&&extensionAlpha===1&&effectiveOpacity===1&&Number(after.opacity)===1&&
      fs.visibility==='visible'&&after.visibility==='visible'&&after.display!=='none'&&after.content!=='none'&&after.content!=='normal';
    const rows=[...panel.querySelectorAll('.sv-setting-row')].filter($isRendered),row=rows.at(-1),control=row?.querySelector('.sv-setting-control');
    const main=row?.querySelector('.sv-setting-main'),rowRect=row?rect(row):null,mainRect=main?rect(main):null,controlRect=control?rect(control):null;
    const disclosures=[...panel.querySelectorAll('.sv-disclosure-trigger')].filter(e=>$isRendered(e)&&
      !!(e.compareDocumentPosition(footer)&Node.DOCUMENT_POSITION_FOLLOWING));
    const lastDisclosure=disclosures.at(-1),disclosureRect=lastDisclosure?rect(lastDisclosure):null;
    const disclosureText=lastDisclosure?.querySelector('.sv-disclosure-text'),disclosureTextRect=disclosureText?rect(disclosureText):null;
    const aboveFooter=r=>!!r&&r.width>0&&r.height>0&&r.left>=viewport.left&&r.right<=viewport.right&&
      r.top>=viewport.top&&r.bottom<=Math.min(viewport.bottom,fr.top);
    // Keep border-edge probes as diagnostics; interactive reachability uses the actual content and control.
    const rowSamples=rowRect?samples(rowRect,row):[],mainSamples=mainRect?samples(mainRect,main):[],
      controlSamples=controlRect?samples(controlRect,control):[],
      disclosureEdgeSamples=disclosureRect?samples(disclosureRect,lastDisclosure):[],
      disclosureSamples=disclosureTextRect?samples(disclosureTextRect,lastDisclosure):[];
    const paddingBottom=parseFloat(rs.paddingBottom),stripAtViewportEnd=Number.isFinite(paddingBottom)&&paddingBottom>0&&
      strip.width>0&&strip.height>0&&Math.abs(strip.height-paddingBottom)<=1;
    return {mode:root?.dataset.uiMode,appearanceSelected:tab?.getAttribute('aria-selected')==='true'&&$isRendered(panel),
      scroll:{top:region.scrollTop,max:Math.max(0,region.scrollHeight-region.clientHeight),clientHeight:region.clientHeight,
        scrollHeight:region.scrollHeight,paddingBottom,overflowY:rs.overflowY,viewport},
      footer:{rect:fr,backgroundColor:fs.backgroundColor,backgroundAlpha,effectiveOpacity,
        extension:{backgroundColor:after.backgroundColor,backgroundAlpha:extensionAlpha,opacity:after.opacity,display:after.display,visibility:after.visibility}},
      bottomStrip:{rect:strip,samples:stripSamples,atViewportEnd:stripAtViewportEnd,opaque,
        allHitsOwned:stripSamples.length===9&&stripSamples.every(sample=>sample.owned)},
      lastSetting:{rowCount:rows.length,index:rows.length-1,testId:row?.dataset.testid??null,rect:rowRect,mainRect,controlRect,
        rowSamples,rowEdgeSamplesDiagnosticOnly:true,mainSamples,controlSamples,
        fullyAboveFooter:aboveFooter(rowRect)&&aboveFooter(mainRect)&&aboveFooter(controlRect),
        allHitsOwned:mainSamples.length===9&&controlSamples.length===9&&mainSamples.every(sample=>sample.owned)&&controlSamples.every(sample=>sample.owned)},
      lastDisclosure:{count:disclosures.length,tag:lastDisclosure?.tagName??null,rect:disclosureRect,contentRect:disclosureTextRect,
        samples:disclosureSamples,edgeSamples:disclosureEdgeSamples,roundedEdgeSamplesDiagnosticOnly:true,
        expanded:lastDisclosure?.getAttribute('aria-expanded'),enabled:!!lastDisclosure&&!lastDisclosure.disabled&&lastDisclosure.getAttribute('aria-disabled')!=='true',
        fullyAboveFooter:aboveFooter(disclosureRect)&&aboveFooter(disclosureTextRect),
        allHitsOwned:disclosureSamples.length===9&&disclosureSamples.every(sample=>sample.owned)}};
  `,regionSelector);
}

async function wheelTo({ui,wait},target) {
  const before=await readFooter(ui);
  requireValue(before,"The active Appearance footer is unavailable.");
  const desired=target==="top"?0:target==="end"?before.scroll.max:target;
  requireValue(Number.isFinite(desired)&&desired>=0&&desired<=before.scroll.max+1,"The original Settings scroll position is no longer reachable.");
  const delta=desired===0?-Math.ceil(before.scroll.top+before.scroll.clientHeight):
    desired===before.scroll.max?Math.ceil(before.scroll.max-before.scroll.top+before.scroll.clientHeight):Math.round(desired-before.scroll.top);
  if(delta!==0)await ui.wheel(regionSelector,delta);
  let stableTop=null,stableCount=0;
  const settled=await wait(async()=>{
    const state=await readFooter(ui);
    if(!state)return null;
    const expected=target==="end"?state.scroll.max:desired;
    // W3C wheel deltas are integers; retain the measured CSS-pixel readback.
    if(Math.abs(state.scroll.top-expected)>1){stableCount=0;return null;}
    stableCount=state.scroll.top===stableTop?stableCount+1:1;
    stableTop=state.scroll.top;
    return stableCount>=3?state:null;
  },"settled real Settings wheel position");
  return {...settled,wheel:{deltaY:delta,executed:delta!==0}};
}

/** Inspect the sticky footer and actual scroll reachability without changing a setting. */
export async function verifySettingsFooter(context,{name,captureState=false}) {
  const {ui,check,capture}=context;
  const before=await readFooter(ui);
  requireValue(before?.mode==="full"&&before.appearanceSelected&&before.scroll.max>0&&/^(auto|scroll)$/.test(before.scroll.overflowY),
    "Footer acceptance requires the overflowing, active Full Appearance page.");
  const evidence={originalScrollTop:before.scroll.top};
  let failure=null;
  try {
    evidence.top=await wheelTo(context,"top");
    const sealed=evidence.top.bottomStrip;
    check(name+"-settings-footer-bottom-strip",sealed.atViewportEnd&&sealed.opaque&&sealed.allHitsOwned);
    if(captureState)await capture(name+"-settings-footer-sealed.png",{settingsFooter:evidence.top});
    evidence.end=await wheelTo(context,"end");
    evidence.actualWheelInput=evidence.top.wheel.executed&&evidence.end.wheel.executed;
    const endStrip=evidence.end.bottomStrip,last=evidence.end.lastSetting,disclosure=evidence.end.lastDisclosure;
    check(name+"-settings-footer-bottom-strip-at-end",endStrip.atViewportEnd&&endStrip.opaque&&endStrip.allHitsOwned);
    check(name+"-settings-last-item-reachable",last.rowCount===before.lastSetting.rowCount&&last.fullyAboveFooter&&last.allHitsOwned);
    check(name+"-settings-last-disclosure-reachable",disclosure.tag==="BUTTON"&&disclosure.enabled&&
      disclosure.fullyAboveFooter&&disclosure.allHitsOwned&&["false","true"].includes(disclosure.expanded));
    if(captureState)await capture(name+"-settings-last-item.png",{settingsFooter:evidence.end});
    const trigger=await ui.read(`const region=$visible(arguments[0]),panel=region?.querySelector('.sv-tabpanel:not([data-inert="true"])');
      const footer=panel?.querySelector('.settings-footer');
      return [...panel?.querySelectorAll('.sv-disclosure-trigger')??[]].filter(e=>$isRendered(e)&&
        !!(e.compareDocumentPosition(footer)&Node.DOCUMENT_POSITION_FOLLOWING)).at(-1)??null;`,regionSelector);
    requireValue(trigger,"The last Settings disclosure is unavailable.");
    await ui.pointer(trigger);
    await context.wait(()=>ui.read("return arguments[0].getAttribute('aria-expanded')!==arguments[1];",trigger,disclosure.expanded),"last Settings disclosure toggled by pointer");
    await ui.pointer(trigger);
    await context.wait(()=>ui.read("return arguments[0].getAttribute('aria-expanded')===arguments[1];",trigger,disclosure.expanded),"last Settings disclosure restored by pointer");
    evidence.disclosureInteraction={actualPointerInput:true,originalExpanded:disclosure.expanded,restored:true};
    check(name+"-settings-last-disclosure-pointer",true);
  }catch(error){
    failure=error;
    evidence.failureState=await readFooter(ui).catch(()=>null);
    await capture(name+"-settings-footer-failure.png",{settingsFooter:evidence}).catch(()=>undefined);
  }finally{
    try{
      const restored=await wheelTo(context,before.scroll.top);
      evidence.restoredScrollTop=restored.scroll.top;
      evidence.restoreWheel=restored.wheel;
      evidence.scrollDifference=restored.scroll.top-before.scroll.top;
      check(name+"-settings-footer-restored-scroll",Math.abs(evidence.scrollDifference)<=1);
    }catch(error){
      evidence.restoreFailed=true;
      evidence.restoreFailureState=await readFooter(ui).catch(()=>null);
      await capture(name+"-settings-footer-restore-failure.png",{settingsFooter:evidence}).catch(()=>undefined);
      failure=failure===null?error:new AggregateError([failure,error],"Settings footer verification and scroll restoration failed.");
    }
  }
  if(failure!==null)throw failure;
  return evidence;
}
