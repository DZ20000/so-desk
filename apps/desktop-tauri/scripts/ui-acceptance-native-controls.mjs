/**
 * Native-control paint classification for acceptance only. The global interaction
 * visibility helper is deliberately unchanged. Labels and DOM markers are never
 * paint evidence; an unknown clipping form remains a counted native control.
 */
export function classifyNativeControl({control,ancestors=[],popupState="unknown"}) {
  const visible=(reason)=>({category:"visible",reason});
  if([control,...ancestors].some(node=>node?.style?.display==="none")) {
    return {category:"notRendered",reason:"computed-display-none"};
  }
  if(["hidden","collapse"].includes(control?.style?.visibility)) {
    return {category:"notRendered",reason:"computed-visibility-hidden"};
  }
  if(control?.tag!=="SELECT")return visible("native-control");
  if(popupState!=="closed")return visible(popupState==="open"?"native-popup-open":"native-popup-state-unknown");
  const [label,container]=ancestors;
  if(control.tabIndex!==-1||label?.tag!=="LABEL"||container?.tag!=="DIV"||
    container.testId!=="hidden-select-container"||container.ariaHidden!=="true") {
    return visible("auxiliary-structure-unproven");
  }
  const style=container.style,rect=container.rect;
  // The observed React Aria proxy owns a real, tiny fixed box. display:contents
  // and a static legacy clip do not establish a clipping/compositing boundary.
  if(!rect||![rect.left,rect.top,rect.width,rect.height].every(Number.isFinite)||
    rect.width<=0||rect.height<=0||rect.width>1||rect.height>1||
    style?.display!=="block"||!["fixed","absolute"].includes(style.position)||
    style.overflowX!=="hidden"||style.overflowY!=="hidden") {
    return visible("auxiliary-box-unproven");
  }
  const clip=typeof style.clip==="string"?style.clip.replace(/\s+/gu,""):"";
  const clipPath=typeof style.clipPath==="string"?style.clipPath.replace(/\s+/gu,""):"";
  const emptyClip=clip==="rect(0px,0px,0px,0px)";
  const emptyClipPath=clipPath==="inset(50%)";
  const proof={tag:container.tag,testId:container.testId,rect,
    position:style.position,display:style.display,overflowX:style.overflowX,overflowY:style.overflowY,
    clip:style.clip,clipPath:style.clipPath,opacity:style.opacity};
  // Require both observed zero-area forms, not a partial clip, a guessed shape,
  // or a library-specific marker alone.
  if(emptyClip&&emptyClipPath)return {category:"clipped",reason:"auxiliary-empty-clip-and-clip-path",proof};
  // Zero opacity is accepted only for that same <=1x1 auxiliary box with neutral
  // clipping. Near-zero opacity, unknown clip forms and large overlays count.
  if(style.opacity==="0"&&clip==="auto"&&clipPath==="none") {
    return {category:"transparent",reason:"auxiliary-zero-opacity",proof};
  }
  return visible("auxiliary-clipping-unproven");
}

/** Self-contained read-only DOM sampler; serialized into the owned WebView. */
export function collectNativeControls(classify,scope=document,readStyle=getComputedStyle) {
  const empty=()=>({total:0,rendered:0,notRendered:0,clipped:0,transparent:0,visible:0});
  const result={selects:empty(),details:empty(),reasonCounts:{},controls:[]};
  const sample=node=>{
    const r=node.getBoundingClientRect(),s=readStyle(node);
    return {tag:node.tagName,testId:node.getAttribute("data-testid"),ariaHidden:node.getAttribute("aria-hidden"),
      tabIndex:node.tabIndex,
      rect:{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height},
      style:{display:s.display,visibility:s.visibility,position:s.position,overflowX:s.overflowX,overflowY:s.overflowY,
        clip:s.clip,clipPath:s.clipPath,opacity:s.opacity}};
  };
  for(const [index,element] of [...scope.querySelectorAll("select,details")].entries()) {
    const control=sample(element),ancestors=[];
    for(let parent=element.parentElement;parent;parent=parent.parentElement)ancestors.push(sample(parent));
    let popupState="not-applicable";
    if(control.tag==="SELECT") {
      try {popupState=element.matches(":open")?"open":"closed";} catch {popupState="unknown";}
    }
    const decision=classify({control,ancestors,popupState});
    const counts=control.tag==="SELECT"?result.selects:result.details;
    counts.total+=1;
    counts[decision.category]+=1;
    if(decision.category!=="notRendered")counts.rendered+=1;
    result.reasonCounts[decision.reason]=(result.reasonCounts[decision.reason]??0)+1;
    result.controls.push({index,tag:control.tag,testId:control.testId,rect:control.rect,
      category:decision.category,reason:decision.reason,...(decision.proof?{container:decision.proof}:{})});
  }
  return result;
}
