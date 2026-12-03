import { normalize } from "node:path";
import { classifyNativeControl, collectNativeControls } from "./ui-acceptance-native-controls.mjs";
import { classifySidebarGeometry, collectSidebarGeometry } from "./ui-acceptance-sidebar.mjs";
import { inspectRelativeTime } from "./ui-acceptance-relative-time.mjs";

const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
export const testId = (value) => {
  requireValue(/^[a-z][a-z0-9-]*$/u.test(value), "Acceptance test id is invalid.");
  return `[data-testid="${value}"]`;
};
const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
export const samePath = (left, right) => normalize(left).toLowerCase() === normalize(right).toLowerCase();

export function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

export function assertActive(signal) {
  requireValue(signal?.aborted !== true, "Acceptance was cancelled.");
}

export async function waitFor(read, description, timeoutMs = 25_000, signal) {
  const deadline = Date.now() + timeoutMs;
  do {
    assertActive(signal);
    const value = await read();
    assertActive(signal);
    if (value) return value;
    await pause(100);
  } while (Date.now() < deadline);
  throw new Error(`Acceptance timed out: ${description}.`);
}

export function browser(driver, signal) {
  // Inactive V2 routes stay mounted. Never accidentally inspect or interact with
  // their hidden controls, and never synthesize click/change events in script.
  const prelude = `
    const $isRendered=e=>{if(!e||e.closest('[hidden],[inert]'))return false;const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none';};
    const $allVisible=selector=>[...document.querySelectorAll(selector)].filter($isRendered);
    const $visible=selector=>$allVisible(selector)[0]??null;
  `;
  const read = (script, ...args) => { assertActive(signal); return driver.command("/execute/sync", "POST", { script: prelude + script, args }); };
  const control = async (method, params = {}) => {
    assertActive(signal);
    const result = await driver.command("/execute/async", "POST", {
      script: `const done=arguments[arguments.length-1];
        const bridge=window.__TAURI_INTERNALS__;
        if(!bridge || typeof bridge.invoke!=='function'){done({ok:false});return;}
        bridge.invoke('control_call',{method:arguments[0],params:arguments[1]})
          .then(value=>done({ok:true,value}),()=>done({ok:false}));`,
      args: [method, params],
    });
    requireValue(result?.ok === true, `Acceptance control call failed: ${method}.`);
    return result.value;
  };
  const pointer = async (selectorOrElement, button = 0) => {
    const attempts=[];
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const info = await read(`
        const e=typeof arguments[0]==='string'?$visible(arguments[0])??document.querySelector(arguments[0]):arguments[0];
        if(!e)return {missing:true};
        for(let p=e.parentElement;p;p=p.parentElement){
          if((p.hidden||p.inert)&&p.id){const trigger=$allVisible('[aria-controls]').find(b=>b.getAttribute('aria-controls')===p.id&&b.hasAttribute('aria-expanded'));if(trigger)return {reveal:trigger};}
        }
        const r=e.getBoundingClientRect(),x=Math.min(innerWidth-2,Math.max(2,r.left+r.width/2)),y=Math.min(innerHeight-2,Math.max(2,r.top+r.height/2));
        const hit=document.elementFromPoint(x,y),style=getComputedStyle(e);
        const diagnostic={tag:e.tagName,type:e.getAttribute('type'),role:e.getAttribute('role'),testId:e.dataset.testid??null,
          rect:{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height},
          clip:style.clip,clipPath:style.clipPath,hitTag:hit?.tagName??null,hitTestId:hit?.dataset.testid??null};
        if($isRendered(e)&&r.top>=0&&r.bottom<=innerHeight&&(hit===e||e.contains(hit)))return {element:e,disabled:e.disabled===true||e.getAttribute('aria-disabled')==='true',diagnostic};
        for(let p=e.parentElement;p;p=p.parentElement){
          const style=getComputedStyle(p),pr=p.getBoundingClientRect();
          if(/auto|scroll/.test(style.overflowY)&&p.scrollHeight>p.clientHeight+1&&pr.width>0&&pr.height>0){
            // The ancestor's center can hit a nested history scroller instead.
            // Wheel over the target's visible edge in the intended container.
            const scrollX=Math.min(innerWidth-2,Math.max(2,Math.min(pr.right-2,Math.max(pr.left+2,r.left+r.width/2))));
            const scrollY=Math.min(innerHeight-2,Math.max(2,Math.min(pr.bottom-2,Math.max(pr.top+2,r.top+r.height/2))));
            return {scroll:{x:Math.round(scrollX),y:Math.round(scrollY),deltaY:Math.round(r.top<pr.top?-Math.min(400,pr.top-r.top+48):Math.min(400,Math.max(80,r.bottom-pr.bottom+48)))},
              diagnostic:{...diagnostic,scrollTop:p.scrollTop,scrollMax:p.scrollHeight-p.clientHeight,
                scrollBounds:{top:pr.top,bottom:pr.bottom,height:pr.height}}};
          }
        }
        return {blocked:true,diagnostic};`, selectorOrElement);
      if(info?.diagnostic)attempts.push({attempt:attempt+1,...info.diagnostic,...(info.scroll?{requestedDeltaY:info.scroll.deltaY}:{})});
      requireValue(!info?.missing && !info?.blocked, "Acceptance control is missing or not pointer-reachable. "+JSON.stringify({attempts}));
      if (info.reveal) { await pointer(info.reveal); continue; }
      if (info.scroll) {
        assertActive(signal);
        await driver.command("/actions", "POST", { actions: [{ type: "wheel", id: "acceptance-wheel", actions: [{ type: "scroll", origin: "viewport", deltaX: 0, ...info.scroll, duration: 120 }] }] });
        await pause(80);
        continue;
      }
      requireValue(info.element?.[ELEMENT] && !info.disabled, "Acceptance control is disabled or not a WebDriver element.");
      assertActive(signal);
      try {
        await driver.command("/actions", "POST", { actions: [{ type: "pointer", id: "acceptance-mouse", parameters: { pointerType: "mouse" }, actions: [
          { type: "pointerMove", duration: 0, origin: info.element, x: 0, y: 0 },
          { type: "pointerDown", button }, { type: "pointerUp", button },
        ] }] });
      } finally { await driver.command("/actions", "DELETE").catch(() => undefined); }
      return info.element;
    }
    throw new Error("Acceptance control could not be reached by native scrolling. "+JSON.stringify({attempts}));
  };
  const keys = (element, text) => { assertActive(signal); return driver.command(`/element/${encodeURIComponent(element[ELEMENT])}/value`, "POST", { text, value: Array.from(text) }); };
  const fill = async (selector, text) => {
    const element = await pointer(selector);
    await keys(element, `\uE009a\uE000\uE003${text}`);
  };
  const choose = async (selector, value) => {
    // A collapsed Disclosure is opened by pointer(), using its real trigger.
    // Modal Select popovers can make the original trigger inert while open.
    const kind = await read(`const e=$visible(arguments[0])??document.querySelector(arguments[0]);return e?{tag:e.tagName,role:e.getAttribute('role'),popup:e.getAttribute('aria-haspopup')}:null;`, selector);
    requireValue(kind, "Acceptance select is missing.");
    requireValue(kind.tag !== "SELECT" && (kind.role === "combobox" || kind.popup === "listbox"), "Acceptance expected the token select trigger.");
    const trigger = await pointer(selector);
    let option;
    try {
      option = await waitFor(() => read(`const t=arguments[0],p=document.getElementById(t?.getAttribute('aria-controls'));return p?[...p.querySelectorAll('[role="option"]')].find(o=>$isRendered(o)&&o.dataset.value===arguments[1]&&o.getAttribute('aria-disabled')!=='true')??null:null;`, trigger, String(value)), "token select option", 5_000, signal);
    } catch (error) {
      const evidence = await read(`const t=document.querySelector(arguments[0]);return {trigger:{present:!!t,rendered:$isRendered(t),inert:!!t?.closest('[inert]'),expanded:t?.getAttribute('aria-expanded'),controls:t?.getAttribute('aria-controls')},listboxes:[...document.querySelectorAll('[role="listbox"]')].slice(0,12).map(p=>({id:p.id,rendered:$isRendered(p),options:p.querySelectorAll('[role="option"]').length,matchingOptions:[...p.querySelectorAll('[role="option"]')].filter(o=>o.dataset.value===arguments[1]).length}))};`, selector, String(value)).catch(() => null);
      throw new Error(`${error.message} Select structure: ${JSON.stringify(evidence)}`, { cause: error });
    }
    requireValue(option?.[ELEMENT], "Acceptance token select omitted its semantic option value.");
    await pointer(option);
    await waitFor(() => read("const t=$visible(arguments[0]);return !!t&&t.getAttribute('aria-expanded')!=='true';", selector), "select dismissal", 5_000, signal);
    return trigger;
  };

  const menuAction = async (id) => {
    await pointer(testId("shell-menu"));
    if (["nav-terminal","nav-python","nav-browser","nav-computer","nav-workflows"].includes(id)) await pointer(testId("nav-developer-toggle"));
    await pointer(testId(id));
  };
  const navigate = async (view) => {
    await menuAction(view==="tasks" ? "sidebar-all-conversations" : `nav-${view}`);
    await waitFor(() => read("return $visible('[data-testid=route-content]')?.dataset.route===arguments[0];", view), `navigate ${view}`, 25_000, signal);
  };
  const element = (selector) => read("return typeof arguments[0]==='string'?$visible(arguments[0]):arguments[0];", selector);
  const key = async (text) => keys(await driver.command("/element/active"), text);
  const hover = async (selector) => {
    const target = await element(selector);
    requireValue(target?.[ELEMENT], "Acceptance hover target is missing.");
    await driver.command("/actions", "POST", { actions: [{ type: "pointer", id: "acceptance-mouse", parameters: { pointerType: "mouse" }, actions: [{ type: "pointerMove", duration: 50, origin: target, x: 0, y: 0 }] }] });
  };
  const wheel = async (selector, deltaY) => {
    const bounds = await read("const e=typeof arguments[0]==='string'?$visible(arguments[0]):arguments[0],r=e?.getBoundingClientRect();return r?{x:Math.round(r.left+r.width/2),y:Math.round(Math.max(2,Math.min(innerHeight-2,r.top+r.height/2)))}:null;", selector);
    requireValue(bounds, "Acceptance scroll target is missing.");
    await driver.command("/actions", "POST", { actions: [{ type: "wheel", id: "acceptance-wheel", actions: [{ type: "scroll", origin: "viewport", ...bounds, deltaX: 0, deltaY, duration: 120 }] }] });
  };
  return { read, control, pointer, keys, fill, choose, navigate, menuAction, element, key, hover, wheel };
}

export function windowContentMatches(native, width, height) {
  const scale = native?.dpi / 96;
  return Number.isFinite(scale) && scale > 0
    && native?.clientUnit === "win32-physical-client-pixels-per-monitor-v2"
    && native.physicalClientBounds?.width === Math.round(width * scale)
    && native.physicalClientBounds?.height === Math.round(height * scale);
}

/** DOM viewport observation; the owned Win32 client is the native size authority. */
export async function readWebViewViewport(driver) {
  const viewport=await driver.command("/execute/sync","POST",{
    script:"return {innerWidth,innerHeight,outerWidth,outerHeight,screenX,screenY,devicePixelRatio,screen:{width:screen.width,height:screen.height,availWidth:screen.availWidth,availHeight:screen.availHeight},visualViewport:window.visualViewport?{width:visualViewport.width,height:visualViewport.height,scale:visualViewport.scale}:null};",
    args:[],
  });
  requireValue(Number.isFinite(viewport?.innerWidth)&&viewport.innerWidth>0&&
    Number.isFinite(viewport?.innerHeight)&&viewport.innerHeight>0&&
    Number.isFinite(viewport?.devicePixelRatio)&&viewport.devicePixelRatio>0,"Acceptance could not read the real WebView viewport.");
  return {...viewport,source:"dom-window"};
}

export async function setWindowContentSize(driver, width, height, signal) {
  assertActive(signal);
  requireValue(typeof driver.readNativeWindow === "function" && typeof driver.resizeNativeClient === "function", "Owned native window sizing is unavailable.");
  // Tauri sizes describe logical client pixels. WebView2's W3C set rect changes
  // the WebView viewport without resizing its host, so never use it here.
  // The guarded HWND resize preserves position, z-order and activation.
  const requested = { width, height, unit: "native-logical-client-pixels" };
  let setResponse, native;
  const record = async () => {
    const viewport = await readWebViewViewport(driver).catch(() => null);
    const measurement = { requested, setResponse, native, viewport, dimensionAuthority:"owned-win32-per-monitor-v2" };
    driver.windowMeasurements?.push(measurement);
    return measurement;
  };
  try {
    setResponse = await driver.resizeNativeClient(width, height);
    await waitFor(async () => {
      native = await driver.readNativeWindow();
      return windowContentMatches(native, width, height);
    }, "requested native client dimensions in physical pixels", 5_000, signal);
    const measurement=await record();
    requireValue(measurement.viewport!==null,"Acceptance resized the native window but could not observe its WebView viewport.");
    return measurement;
  } catch (error) {
    const measurement = await record();
    throw new Error(`${error.message} Window geometry: ${JSON.stringify(measurement)}`, { cause: error });
  }
}

export async function inspectLayout(driver, ui) {
  const nativeWindow = await driver.readNativeWindow();
  requireValue(nativeWindow?.clientUnit==="win32-physical-client-pixels-per-monitor-v2"&&
    Number.isFinite(nativeWindow.dpi)&&nativeWindow.dpi>0&&nativeWindow.visible===true&&nativeWindow.minimized===false&&
    ["x","y","width","height"].every(key=>Number.isFinite(nativeWindow.physicalClientBounds?.[key]))&&
    nativeWindow.physicalClientBounds.x===0&&nativeWindow.physicalClientBounds.y===0&&
    nativeWindow.physicalClientBounds.width>0&&nativeWindow.physicalClientBounds.height>0,
    "Acceptance could not read the visible owned native client rectangle. "+JSON.stringify({nativeWindow}));
  const layout = await ui.read(`
    const nativeControls=(${collectNativeControls.toString()})(${classifyNativeControl.toString()});
    const sidebarGeometry=(${collectSidebarGeometry.toString()})(${classifySidebarGeometry.toString()});
    const visible=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.bottom>0&&r.top<innerHeight;};
    const active=$visible('[data-testid=route-content]');
    const roots=[document.documentElement,document.body,$visible('[data-testid=app-root]'),active].filter(Boolean);
    const scrollbars=[...(active??document).querySelectorAll('*')].filter(e=>visible(e)&&e.scrollHeight>e.clientHeight+2&&/auto|scroll/.test(getComputedStyle(e).overflowY)).slice(0,12).map(e=>({id:e.id||null,width:e.clientWidth,height:e.clientHeight,scrollHeight:e.scrollHeight,scrollbarWidth:getComputedStyle(e).scrollbarWidth,scrollbarColor:getComputedStyle(e).scrollbarColor,webkitWidth:getComputedStyle(e,'::-webkit-scrollbar').width}));
    const customSelectGeometry=$allVisible('.sv-select-trigger').map(trigger=>{
      const value=trigger.querySelector('.sv-select-value'),r=trigger.getBoundingClientRect(),v=value?.getBoundingClientRect();
      const rect=e=>e?{left:e.left,top:e.top,right:e.right,bottom:e.bottom,width:e.width,height:e.height}:null;
      const centerDeltaCssPx=v?Math.abs((v.top+v.bottom-r.top-r.bottom)/2):null;
      const valueWithinTrigger=!!v&&v.width>0&&v.height>0&&v.left>=r.left&&v.right<=r.right&&v.top>=r.top&&v.bottom<=r.bottom;
      return {testId:trigger.getAttribute('data-testid'),trigger:rect(r),value:rect(v),
        containsOptionCheck:!!value?.querySelector('.sv-option-check'),containsOptionText:!!value?.querySelector('.sv-option-text'),
        valueWithinTrigger,centerDeltaCssPx,verticallyCentered:centerDeltaCssPx!==null&&centerDeltaCssPx<=0.5};
    });
    const customSelectGeometryAllFit=customSelectGeometry.every(item=>item.valueWithinTrigger&&item.verticallyCentered);
    return {width:innerWidth,height:innerHeight,language:document.documentElement.lang,theme:document.documentElement.dataset.theme,overflow:roots.some(e=>e.scrollWidth>e.clientWidth+2),scrollbars,
      webview:{innerWidth,innerHeight,outerWidth,outerHeight,screenX,screenY,devicePixelRatio,
        visualViewport:window.visualViewport?{width:visualViewport.width,height:visualViewport.height,scale:visualViewport.scale}:null,
        uiScaleSelection:document.querySelector('[data-testid=ui-scale-select]')?.dataset.value??null,rootCssZoom:getComputedStyle(document.documentElement).zoom},
      route:active?.dataset.route??null,mode:$visible('[data-testid=app-root]')?.dataset.uiMode??null,
      visibleNativeSelects:nativeControls.selects.visible,visibleNativeDetails:nativeControls.details.visible,
      nativeControls,customSelectGeometry,customSelectGeometryAllFit,sidebarGeometry};`);
  requireValue(Number.isFinite(layout.webview?.devicePixelRatio) && layout.webview.devicePixelRatio > 0 && layout.width > 0 && layout.height > 0, "Acceptance could not read WebView dimensions and pixel ratio.");
  const relativeTime = await inspectRelativeTime(ui, layout);
  return { ...layout, relativeTime, nativeWindow, dimensionAuthority:"owned-win32-per-monitor-v2", zoomReadback: "No exact WebView zoom getter is exposed; DPR, visual viewport scale and the UI preference are separate observations." };
}
