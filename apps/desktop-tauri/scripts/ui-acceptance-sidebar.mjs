/** Pure classification: raw CSS geometry is retained, including inert/offscreen rows. */
export function classifySidebarGeometry(raw) {
  const q=value=>Math.round(value*64)/64;
  const box=value=>value&&["left","top","right","bottom","width","height"].every(key=>Number.isFinite(value[key]))&&value.width>0&&value.height>0;
  const horizontal=(inner,outer)=>box(inner)&&box(outer)&&q(inner.left)>=q(outer.left)&&q(inner.right)<=q(outer.right);
  const contained=(inner,outer)=>horizontal(inner,outer)&&q(inner.top)>=q(outer.top)&&q(inner.bottom)<=q(outer.bottom);
  const rows=(Array.isArray(raw.rows)?raw.rows:[]).map(row=>{
    const rowWithinList=horizontal(row.row?.rect,raw.list?.clientBounds);
    const rowWithinSidebar=horizontal(row.row?.rect,raw.sidebar?.clientBounds);
    const present=row.ageCount===1,absent=row.ageCount===0;
    const ranges=Array.isArray(row.ageRangeRects)?row.ageRangeRects:[];
    const ageLineCount=present?new Set(ranges.filter(box).map(rect=>q(rect.top)+":"+q(rect.bottom))).size:0;
    const ageWithinRow=present?contained(row.age?.rect,row.row?.clientBounds):null;
    const ageWithinList=present?horizontal(row.age?.rect,raw.list?.clientBounds):null;
    const ageWithinSidebar=present?horizontal(row.age?.rect,raw.sidebar?.clientBounds):null;
    const ageSingleLine=present?ageLineCount===1&&row.ageRangeCount===ranges.length:null;
    const ageUnclipped=present?box(row.age?.rect)&&ranges.length>0&&
      Number.isFinite(row.age.clientWidth)&&Number.isFinite(row.age.scrollWidth)&&row.age.scrollWidth<=row.age.clientWidth&&
      Number.isFinite(row.age.clientHeight)&&Number.isFinite(row.age.scrollHeight)&&row.age.scrollHeight<=row.age.clientHeight&&
      ranges.every(rect=>contained(rect,row.age.clientBounds)):null;
    const fits=row.buttonCount===1&&rowWithinList&&rowWithinSidebar&&
      (absent||(present&&ageWithinRow&&ageWithinList&&ageWithinSidebar&&ageSingleLine&&ageUnclipped));
    return {...row,rowWithinList,rowWithinSidebar,ageLineCount,ageWithinRow,ageWithinList,ageWithinSidebar,ageSingleLine,ageUnclipped,fits};
  });
  const base={...raw,unit:"css-pixels",horizontalContainment:true,
    comparisonResolutionCssPx:1/64,comparisonRounding:"nearest-1/64-css-pixel; raw measurements retained",rows};
  if(raw.mode==="simple")return {...base,applicable:false,reason:"simple-mode",measurementValid:raw.rootCount===1,allRowsFit:null};
  if(raw.mode==="full"&&raw.rail===true&&raw.totalRowCount===0&&rows.length===0){
    return {...base,applicable:false,reason:"rail-without-rows",measurementValid:raw.rootCount===1&&raw.sidebarCount===1,allRowsFit:null};
  }
  const measurementValid=raw.rootCount===1&&raw.mode==="full"&&raw.rail===false&&raw.sidebarCount===1&&
    box(raw.sidebar?.clientBounds)&&box(raw.list?.clientBounds)&&raw.totalRowCount===rows.length&&rows.length>0;
  return {...base,applicable:true,reason:measurementValid?"full-sidebar":"invalid-sidebar-structure",
    measurementValid,allRowsFit:measurementValid&&rows.every(row=>row.fits)};
}

/** Browser-side reader. It never filters via hidden/inert or reads task text. */
export function collectSidebarGeometry(classify) {
  const rect=value=>({left:value.left,top:value.top,right:value.right,bottom:value.bottom,width:value.width,height:value.height});
  const measure=element=>{
    if(!element)return null;
    const r=element.getBoundingClientRect(),s=getComputedStyle(element);
    const number=value=>Number.parseFloat(value)||0;
    const borders={left:number(s.borderLeftWidth),right:number(s.borderRightWidth),top:number(s.borderTopWidth),bottom:number(s.borderBottomWidth)};
    const verticalScrollbar=element.offsetWidth-element.clientWidth-borders.left-borders.right>0.5;
    const horizontalScrollbar=element.offsetHeight-element.clientHeight-borders.top-borders.bottom>0.5;
    // clientWidth/clientHeight are integral CSS metrics. Where there is no
    // scrollbar, retain the fractional border-box edges minus exact CSS borders.
    // A real scrollbar uses its client metrics; sidebar padding keeps rows clear.
    const left=r.left+(verticalScrollbar?element.clientLeft:borders.left);
    const top=r.top+(horizontalScrollbar?element.clientTop:borders.top);
    const right=verticalScrollbar?left+element.clientWidth:r.right-borders.right;
    const bottom=horizontalScrollbar?top+element.clientHeight:r.bottom-borders.bottom;
    return {rect:rect(r),clientBounds:{left,top,right,bottom,width:right-left,height:bottom-top},
      clientBoundsSource:{horizontal:verticalScrollbar?"integer-client-metrics":"border-box-minus-css-borders",
        vertical:horizontalScrollbar?"integer-client-metrics":"border-box-minus-css-borders"},
      clientWidth:element.clientWidth,scrollWidth:element.scrollWidth,clientHeight:element.clientHeight,scrollHeight:element.scrollHeight,
      style:{display:s.display,overflowX:s.overflowX,overflowY:s.overflowY,minWidth:s.minWidth,
        gridTemplateColumns:s.gridTemplateColumns,flex:s.flex,whiteSpace:s.whiteSpace,textOverflow:s.textOverflow,
        paddingLeft:s.paddingLeft,paddingRight:s.paddingRight,fontSize:s.fontSize,lineHeight:s.lineHeight}};
  };
  const roots=[...document.querySelectorAll('[data-testid="app-root"]')];
  const root=roots.length===1?roots[0]:null;
  const sidebars=[...root?.querySelectorAll(".shell-sidebar")??[]];
  const sidebar=sidebars.length===1?sidebars[0]:null,list=sidebar?.querySelector(".shell-live");
  // Measure every group and the persistent conversation anchor, including an
  // empty current-work group. A first-list-only probe would miss attention rows.
  const buttons=[...list?.querySelectorAll('button.tasks-row[data-variant="sidebar"]')??[]];
  const rows=buttons.map((row,index)=>{
    const wrapper=row.closest('[role="listitem"]')??row.parentElement;
    const ages=[...row.querySelectorAll(".tasks-row-age")];
    const age=ages.length===1?ages[0]:null;
    let ageRangeRects=[];
    if(age){const range=document.createRange();range.selectNodeContents(age);ageRangeRects=[...range.getClientRects()].filter(value=>value.width>0&&value.height>0).map(rect);}
    return {index,buttonCount:1,ageCount:ages.length,wrapper:measure(wrapper),row:measure(row),
      title:measure(row?.querySelector(".tasks-row-title")),age:measure(age),
      ageRangeCount:ageRangeRects.length,ageRangeRects:ageRangeRects.slice(0,32)};
  });
  return classify({rootCount:roots.length,mode:root?.dataset.uiMode??null,sidebarCount:sidebars.length,
    rail:sidebar?.dataset.rail==="true",sidebar:measure(sidebar),list:measure(list),totalRowCount:buttons.length,rows});
}
