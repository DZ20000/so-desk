import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { containedPath } from "./ui-acceptance-fixture.mjs";
import { requireValue, testId } from "./ui-acceptance-browser.mjs";

async function protectedSettings(fixture) {
  const path=containedPath(fixture.userDataDirectory,join(fixture.userDataDirectory,"gemini-connection.json"));
  const info=await lstat(path);
  requireValue(info.isFile()&&!info.isSymbolicLink()&&info.nlink===1&&info.size<=65536,"Gemini acceptance settings file is invalid.");
  const text=await readFile(path,"utf8");
  const value=JSON.parse(text);
  requireValue(value.schemaVersion==="scr.gemini-connection-settings/v1"&&value.enabled===false,"Gemini save unexpectedly enabled its listener.");
  return {text,value};
}

async function chooseProtected(ui,id,value) {
  const selector=testId(id);
  const isSelect=await ui.read("const e=$visible(arguments[0]);return e?.getAttribute('role')==='combobox'||e?.getAttribute('aria-haspopup')==='listbox';",selector);
  if(isSelect) return await ui.choose(selector,value);
  const option=await ui.read("const e=$visible(arguments[0]);return [...(e?.querySelectorAll('[data-value]')??[])].find(e=>$isRendered(e)&&e.dataset.value===arguments[1])??null;",selector,value);
  requireValue(option,"Protected-value choice is missing.");
  await ui.pointer(option);
}

export async function verifyGeminiConfiguration({ui,wait,check,capture,fixture}) {
  const open=async()=>{
    if(await ui.read("return !!$visible('[data-testid=gemini-drawer]');"))return;
    await ui.navigate("overview");await ui.pointer(testId("gemini-config"));
    await wait(()=>ui.read("return !!$visible('[data-testid=gemini-drawer]');"),"Gemini drawer");
  };
  const close=async(id="gemini-close")=>{
    await ui.pointer(testId(id));
    await wait(()=>ui.read("return !$visible('[data-testid=gemini-drawer]');"),"Gemini drawer dismissal");
  };
  const save=async(expected)=>{
    await ui.pointer(testId("gemini-save"));
    return await wait(async()=>{
      const status=await ui.control("gemini.connection.read");
      return expected(status)?status:null;
    },"Gemini persisted configuration",40_000);
  };
  const configureProtected=async(ownerAction,authorizationAction,ownerValue,authorizationValue)=>{
    await ui.pointer(testId("gemini-protected-open"));
    await wait(()=>ui.read("return !!$visible('[data-testid=gemini-protected-dialog]');"),"protected-value editor");
    await chooseProtected(ui,"gemini-owner-action",ownerAction);
    await chooseProtected(ui,"gemini-authorization-action",authorizationAction);
    if(ownerAction==="replace")await ui.fill(testId("gemini-owner-subject"),ownerValue);
    if(authorizationAction==="replace")await ui.fill(testId("gemini-introspection-authorization"),authorizationValue);
    await ui.pointer(testId("gemini-protected-apply"));
    await wait(()=>ui.read("return !$visible('[data-testid=gemini-protected-dialog]');"),"protected-value apply");
  };
  const secretOne=`fixture-owner-${fixture.runId}`,secretTwo=`fixture-authorization-${fixture.runId}`;
  const replacement=`fixture-replacement-${fixture.runId}`;
  await open();
  for(const [id,value] of [
    ["gemini-public-url","https://mcp.example.test/mcp"],
    ["gemini-discovery-url","https://auth.example.test/.well-known/oauth-authorization-server"],
    ["gemini-introspection-url","https://auth.example.test/introspect"],
    ["gemini-client-id","acceptance-example-client"],["gemini-port","0"],
  ])await ui.fill(testId(id),value);
  await configureProtected("replace","replace",secretOne,secretTwo);
  const saved=await save(status=>status.phase==="saved"&&status.configuration?.clientId==="acceptance-example-client"&&status.hasOwnerSubject&&status.hasIntrospectionAuthorization);
  check("gemini-save-did-not-start-listener",saved.listenEndpoint===null);
  const first=await protectedSettings(fixture);
  for(const value of [secretOne,secretTwo])requireValue(!first.text.includes(value),"Gemini persisted a fixture protected value in plaintext.");
  for(const key of ["ownerSubjectEncrypted","introspectionAuthorizationEncrypted"]){
    const encrypted=first.value[key];requireValue(typeof encrypted==="string"&&encrypted.length>32,"Gemini omitted protected ciphertext.");
    requireValue(!Buffer.from(encrypted,"base64").includes(Buffer.from(secretOne))&&!Buffer.from(encrypted,"base64").includes(Buffer.from(secretTwo)),"Gemini protected value was only base64 encoded.");
  }
  check("gemini-native-protected-save",true);
  check("gemini-protected-inputs-cleared",await ui.read("return [...document.querySelectorAll('[data-testid=gemini-owner-subject],[data-testid=gemini-introspection-authorization]')].every(e=>e.value==='');"));
  await open();await capture("gemini-saved.png");await close();

  await open();await ui.fill(testId("gemini-client-id"),"unsaved-cancel-value");await close("gemini-cancel");
  check("gemini-cancel-does-not-save",(await ui.control("gemini.connection.read")).configuration.clientId==="acceptance-example-client");
  await open();check("gemini-reopen-restores-saved-value",await ui.read("return $visible('[data-testid=gemini-client-id]')?.value==='acceptance-example-client';"));
  await ui.fill(testId("gemini-client-id"),"unsaved-escape-value");await ui.key("\uE00C");
  await wait(()=>ui.read("return !$visible('[data-testid=gemini-drawer]');"),"Escape dismisses Gemini drawer");
  check("gemini-escape-does-not-save",(await ui.control("gemini.connection.read")).configuration.clientId==="acceptance-example-client");
  check("gemini-escape-restores-trigger-focus",await ui.read("return document.activeElement?.dataset.testid==='gemini-config';"));

  await open();await configureProtected("keep","keep");
  await ui.fill(testId("gemini-client-id"),"acceptance-keep-client");
  await save(status=>status.configuration?.clientId==="acceptance-keep-client"&&status.hasOwnerSubject&&status.hasIntrospectionAuthorization&&status.listenEndpoint===null);
  const kept=await protectedSettings(fixture);
  check("gemini-keep-retains-ciphertexts",kept.value.ownerSubjectEncrypted===first.value.ownerSubjectEncrypted&&kept.value.introspectionAuthorizationEncrypted===first.value.introspectionAuthorizationEncrypted);

  await open();await configureProtected("replace","keep",replacement);
  await save(status=>status.hasOwnerSubject&&status.hasIntrospectionAuthorization&&status.phase==="saved"&&status.listenEndpoint===null);
  const replaced=await wait(async()=>{
    const value=await protectedSettings(fixture);return value.value.ownerSubjectEncrypted!==kept.value.ownerSubjectEncrypted?value:null;
  },"Gemini replacement ciphertext");
  check("gemini-replace-only-targeted-value",replaced.value.introspectionAuthorizationEncrypted===kept.value.introspectionAuthorizationEncrypted&&!replaced.text.includes(replacement));

  await open();await configureProtected("forget","forget");
  await save(status=>status.phase==="unconfigured"&&!status.hasOwnerSubject&&!status.hasIntrospectionAuthorization&&status.listenEndpoint===null);
  const forgotten=await protectedSettings(fixture);
  check("gemini-forget-removes-protected-values",forgotten.value.ownerSubjectEncrypted===null&&forgotten.value.introspectionAuthorizationEncrypted===null);
  await open();check("gemini-reopened-protected-values-never-exposed",await ui.read("return [...document.querySelectorAll('input,textarea')].every(e=>!arguments[0].some(value=>e.value.includes(value)));",[secretOne,secretTwo,replacement]));
  await close();
  return {realIpc:true,nativeProtectedSave:true,plaintextPersisted:false,cancel:true,escape:true,keep:true,replace:true,forget:true,listenerStarted:false};
}
