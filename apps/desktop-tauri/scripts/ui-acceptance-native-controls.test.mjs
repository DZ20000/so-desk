import assert from "node:assert/strict";
import test from "node:test";
import {classifyNativeControl,collectNativeControls} from "./ui-acceptance-native-controls.mjs";

const box=(width=1,height=1)=>({left:-1,top:-1,right:width-1,bottom:height-1,width,height});
const style={display:"block",visibility:"visible",position:"static",overflowX:"visible",overflowY:"visible",
  clip:"auto",clipPath:"none",opacity:"1"};
function fixture() {
  return {
    control:{tag:"SELECT",testId:null,tabIndex:-1,rect:box(120,32),style:{...style,display:"inline-block"}},
    ancestors:[
      {tag:"LABEL",rect:box(120,32),style:{...style,display:"inline"}},
      {tag:"DIV",testId:"hidden-select-container",ariaHidden:"true",rect:box(),
        style:{...style,position:"fixed",overflowX:"hidden",overflowY:"hidden",
          clip:"rect(0px, 0px, 0px, 0px)",clipPath:"inset(50%)"}},
    ],
    popupState:"closed",
  };
}
const category=value=>classifyNativeControl(value).category;

test("native paint: the observed tiny React Aria proxy retains both complete clipping proofs",()=>{
  const value=fixture(),result=classifyNativeControl(value);
  assert.equal(result.category,"clipped");
  assert.equal(result.reason,"auxiliary-empty-clip-and-clip-path");
  assert.equal(result.proof.rect.width,1);
  assert.equal(result.proof.clip,"rect(0px, 0px, 0px, 0px)");
  assert.equal(result.proof.clipPath,"inset(50%)");
});

test("native paint: aria-hidden, inert, hidden and library markers cannot exempt a painted control",()=>{
  const value=fixture();
  value.control.ariaHidden="true";value.control.hidden=true;value.control.inert=true;
  value.ancestors[1].hidden=true;value.ancestors[1].inert=true;
  Object.assign(value.ancestors[1].style,{clip:"auto",clipPath:"none"});
  assert.equal(category(value),"visible");
  for(const field of ["testId","ariaHidden"]) {
    const changed=fixture();changed.ancestors[1][field]=null;
    assert.equal(category(changed),"visible",field);
  }
  const tabbable=fixture();tabbable.control.tabIndex=0;
  assert.equal(category(tabbable),"visible");
  const noLabel=fixture();noLabel.ancestors[0].tag="DIV";
  assert.equal(category(noLabel),"visible");
});

test("native paint: partial, single and unknown clipping forms stay counted",()=>{
  for(const patch of [
    {clip:"rect(0px, 1px, 1px, 0px)",clipPath:"inset(49%)"},
    {clip:"rect(0px, 0px, 0px, 0px)",clipPath:"none"},
    {clip:"auto",clipPath:"inset(50%)"},
    {clipPath:"inset(49.9999%)"},
    {clipPath:"polygon(0 0, 0 0, 0 0)"},
    {clipPath:"url(#unknown-clip)"},
    {clip:"rect(auto, auto, auto, auto)"},
    {clipPath:"inset(50% 50% 50% 50%)"},
  ]) {
    const value=fixture();Object.assign(value.ancestors[1].style,patch);
    assert.equal(category(value),"visible",JSON.stringify(patch));
  }
});

test("native paint: static legacy clips, display contents and invalid proxy geometry cannot bypass the gate",()=>{
  for(const patch of [
    {position:"static"},{position:"relative"},{display:"contents"},{overflowX:"visible"},{overflowY:"visible"},
  ]) {
    const value=fixture();Object.assign(value.ancestors[1].style,patch);
    assert.equal(category(value),"visible",JSON.stringify(patch));
  }
  for(const rect of [box(2,1),box(1,2),box(0,1),box(1,0),box(Number.NaN,1),{...box(),left:Infinity}]) {
    const value=fixture();value.ancestors[1].rect=rect;
    assert.equal(category(value),"visible");
  }
});

test("native paint: zero opacity is restricted to the same tiny auxiliary structure",()=>{
  const transparent=fixture();
  Object.assign(transparent.ancestors[1].style,{clip:"auto",clipPath:"none",opacity:"0"});
  assert.equal(category(transparent),"transparent");
  for(const opacity of ["0.00001","0.01","1","","invalid"]) {
    const value=structuredClone(transparent);value.ancestors[1].style.opacity=opacity;
    assert.equal(category(value),"visible",opacity);
  }
  const overlay=structuredClone(transparent);overlay.ancestors[1].rect=box(320,180);
  assert.equal(category(overlay),"visible");
  const unmarked=structuredClone(transparent);unmarked.ancestors[1].testId=null;
  assert.equal(category(unmarked),"visible");
  const uncertain=structuredClone(transparent);uncertain.ancestors[1].style.clipPath="url(#unknown)";
  assert.equal(category(uncertain),"visible");
});

test("native paint: a native picker with open or unavailable state stays counted",()=>{
  for(const popupState of ["open","unknown",undefined]) {
    const value=fixture();value.popupState=popupState;
    assert.equal(category(value),"visible",String(popupState));
  }
});

test("native paint: details and ordinary native controls receive no auxiliary exemption",()=>{
  const details=fixture();details.control.tag="DETAILS";
  assert.equal(category(details),"visible");
  const ordinary=fixture();ordinary.ancestors=[];
  ordinary.control.style.opacity="0";
  assert.equal(category(ordinary),"visible");
});

test("native paint: actual CSS non-rendering is distinct from clipped or transparent proxies",()=>{
  const hidden=fixture();hidden.ancestors.push({tag:"DIV",style:{...style,display:"none"}});
  assert.equal(category(hidden),"notRendered");
  const invisible=fixture();invisible.control.style.visibility="hidden";
  assert.equal(category(invisible),"notRendered");
  const zeroBox=fixture();zeroBox.control.rect=box(0,0);zeroBox.ancestors=[];
  assert.equal(category(zeroBox),"visible");
});

test("native paint: the serialized sampler preserves total, rendered and exclusion reason counts without text",()=>{
  function element(data,parent=null) {
    return {...data,parentElement:parent,tagName:data.tag,
      getAttribute:name=>name==="data-testid"?data.testId??null:name==="aria-hidden"?data.ariaHidden??null:null,
      getBoundingClientRect:()=>data.rect,matches:()=>false};
  }
  function control(value) {
    let parent=null;
    for(const ancestor of [...value.ancestors].reverse())parent=element(ancestor,parent);
    return element(value.control,parent);
  }
  const clipped=fixture(),transparent=fixture(),painted=fixture(),hidden=fixture(),details=fixture();
  Object.assign(transparent.ancestors[1].style,{clip:"auto",clipPath:"none",opacity:"0"});
  painted.ancestors=[];hidden.ancestors[1].style.display="none";details.control.tag="DETAILS";details.ancestors=[];
  const scope={querySelectorAll:()=>[clipped,transparent,painted,hidden,details].map(control)};
  // The same serialization used by the WebView must not depend on module closures.
  const sampler=Function("return ("+collectNativeControls.toString()+")")();
  const classify=Function("return ("+classifyNativeControl.toString()+")")();
  const result=sampler(classify,scope,node=>node.style);
  assert.deepEqual(result.selects,{total:4,rendered:3,notRendered:1,clipped:1,transparent:1,visible:1});
  assert.deepEqual(result.details,{total:1,rendered:1,notRendered:0,clipped:0,transparent:0,visible:1});
  assert.equal(result.reasonCounts["auxiliary-empty-clip-and-clip-path"],1);
  assert.equal(result.reasonCounts["auxiliary-zero-opacity"],1);
  assert.equal(result.controls.length,5);
  assert.equal(JSON.stringify(result).includes("textContent"),false);
});
