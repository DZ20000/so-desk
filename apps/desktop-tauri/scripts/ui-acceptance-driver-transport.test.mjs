import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { createWebDriverTransport, observeDriverProcess } from "./ui-acceptance-driver-transport.mjs";

const readLifecycle = () => ({ processId: 123, parentProcessId: process.pid, spawnObserved: true,
  exitObserved: false, closed: false, exitCode: null, signal: null, launchErrorCode: null });
async function serverFixture(context, handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  context.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return { server, origin: "http://127.0.0.1:" + server.address().port };
}

test("WebDriver diagnostics classify real socket loss and never replay a POST", async context => {
  let received = 0;
  const {origin} = await serverFixture(context, request => { received += 1; request.resume(); request.socket.destroy(); });
  const transport = createWebDriverTransport({origin, readLifecycle});
  let caught;
  try { await transport.request("/session/private-session/actions", "POST", {privateValue:"never-log-this-body"}); }
  catch (error) { caught = error; }
  assert.ok(caught);
  assert.equal(caught.diagnostic.reason, "connection-lost");
  assert.ok(["UND_ERR_SOCKET", "ECONNRESET", "EPIPE"].includes(caught.diagnostic.causeCode));
  assert.equal(caught.diagnostic.operation, "actions");
  assert.equal(caught.diagnostic.method, "POST");
  assert.equal(received, 1);
  assert.equal(transport.snapshot().totalRequests, 1);
  assert.equal(transport.snapshot().failures.length, 1);
  assert.equal(caught.cause, undefined);
  const encoded = JSON.stringify(transport.snapshot()) + caught.message;
  for (const secret of [origin, "private-session", "never-log-this-body"]) assert.equal(encoded.includes(secret), false);
});

test("WebDriver diagnostics distinguish JSON and W3C rejection without response content", async context => {
  let received = 0;
  const privateText = "private-response-path-and-token";
  const {origin} = await serverFixture(context, (request, response) => {
    request.resume(); received += 1;
    response.setHeader("content-type", "application/json");
    if (received === 1) response.end(JSON.stringify({value:{ready:true}}));
    else if (received === 2) response.end(privateText);
    else { response.statusCode=404; response.end(JSON.stringify({value:{error:"invalid session id",message:privateText}})); }
  });
  const transport = createWebDriverTransport({origin, readLifecycle});
  assert.deepEqual(await transport.request("/status"), {ready:true});
  await assert.rejects(transport.request("/session/private-session/execute/sync", "POST", {script:"private-script"}), error => {
    assert.equal(error.diagnostic.reason, "invalid-json");
    assert.equal(error.diagnostic.phase, "response-json");
    assert.equal(error.diagnostic.lastSuccess.operation, "driver-status");
    return true;
  });
  await assert.rejects(transport.request("/session/private-session/window/rect"), error => {
    assert.equal(error.diagnostic.reason, "http-rejected");
    assert.equal(error.diagnostic.httpStatus, 404);
    assert.equal(error.diagnostic.webdriverError, "invalid session id");
    assert.equal(error.diagnostic.operation, "window-rect");
    assert.equal(error.message.includes(privateText), false);
    return true;
  });
  const encoded = JSON.stringify(transport.snapshot());
  for (const secret of [origin, "private-session", privateText, "private-script"]) assert.equal(encoded.includes(secret), false);
  assert.equal(transport.snapshot().timeoutMs, 15000);
  assert.equal(received, 3);
});

test("WebDriver preserves successful script data that contains error fields", async context => {
  const values = [
    {ok:false,error:"Runtime control requires the workbench."},
    {error:"no such window",message:"private-application-message",stacktrace:"private-application-trace"},
  ];
  let received = 0;
  const {origin} = await serverFixture(context, (request, response) => {
    request.resume(); received += 1;
    response.setHeader("content-type", "application/json");
    if (received <= values.length) response.end(JSON.stringify({value:values[received - 1]}));
    else {
      response.statusCode = 404;
      response.end(JSON.stringify({value:{error:"no such window",message:"private-driver-message"}}));
    }
  });
  const transport = createWebDriverTransport({origin, readLifecycle});
  assert.equal(Buffer.byteLength(JSON.stringify({value:values[0]})), 72);
  for (const value of values)
    assert.deepEqual(await transport.request("/session/private-session/execute/async", "POST", {script:"private-script"}), value);
  assert.equal(transport.snapshot().failures.length, 0);
  await assert.rejects(transport.request("/session/private-session/window"), error => {
    assert.equal(error.diagnostic.reason, "http-rejected");
    assert.equal(error.diagnostic.webdriverError, "no such window");
    assert.equal(error.diagnostic.httpStatus, 404);
    return true;
  });
  assert.equal(received, 3);
  for (const secret of ["private-application-message", "private-application-trace", "private-driver-message", "private-script"])
    assert.equal(JSON.stringify(transport.snapshot()).includes(secret), false);
});

test("WebDriver diagnostics classify a refused listener independently of child state", async context => {
  const {server,origin} = await serverFixture(context, (_request,response) => response.end("{}"));
  await new Promise(resolve => server.close(resolve));
  const transport = createWebDriverTransport({origin,readLifecycle});
  await assert.rejects(transport.request("/session/private-session/window/rect"), error => {
    assert.equal(error.diagnostic.reason, "connection-refused");
    assert.equal(error.diagnostic.causeCode, "ECONNREFUSED");
    assert.equal(error.diagnostic.driver.closed, false);
    assert.equal(error.diagnostic.driver.exitCode, null);
    return true;
  });
});

test("WebDriver diagnostics preserve cancellation without leaking its reason or sending a command", async context => {
  let received = 0;
  const {origin} = await serverFixture(context, (_request,response) => {received+=1;response.end("{}");});
  const controller = new AbortController();
  controller.abort(new Error("private-cancellation-reason"));
  const transport = createWebDriverTransport({origin,readLifecycle,signal:controller.signal});
  await assert.rejects(transport.request("/session/private-session/actions","POST",{privateBody:"secret"}), error => {
    assert.equal(error.diagnostic.reason,"lifetime-aborted");
    assert.equal(error.diagnostic.parentAborted,true);
    assert.equal(error.diagnostic.requestTimedOut,false);
    assert.equal(error.message.includes("private-cancellation-reason"),false);
    assert.equal(error.cause,undefined);
    return true;
  });
  assert.equal(received,0);
});

test("WebDriver lifecycle evidence observes an actual owned child exit and close", async () => {
  const child = spawn(process.execPath,["-e","setTimeout(()=>process.exit(7),40)"],{windowsHide:true,stdio:"ignore"});
  const observe = observeDriverProcess(child);
  await once(child,"close");
  const evidence = observe();
  assert.equal(evidence.spawnObserved,true);
  assert.equal(evidence.exitObserved,true);
  assert.equal(evidence.closed,true);
  assert.equal(evidence.exitCode,7);
  assert.equal(evidence.signal,null);
  assert.equal(evidence.processId,child.pid);
  assert.equal(evidence.parentProcessId,process.pid);
  assert.ok(evidence.closeAfterMs>=evidence.exitAfterMs);
  assert.ok(Number.isFinite(Date.parse(evidence.spawnedAt)));
  assert.equal(JSON.stringify(evidence).includes(process.execPath),false);
});

test("WebDriver diagnostics retain the latest failures after startup noise without replay or payloads", async context => {
  let received = 0, receivedPosts = 0;
  const privateText = "private-capacity-response-path";
  const {origin} = await serverFixture(context, (request, response) => {
    request.resume(); received += 1;
    if (request.method === "POST") receivedPosts += 1;
    if (received === 19) { request.socket.destroy(); return; }
    response.statusCode = received <= 18 ? 500 : 404;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({value:{error:received <= 18 ? "unknown error" : "no such window",message:privateText}}));
  });
  const transport = createWebDriverTransport({origin, readLifecycle});
  for (let index = 0; index < 18; index += 1) {
    await assert.rejects(transport.request("/status"), error => {
      assert.equal(error.diagnostic.reason, "http-rejected");
      return true;
    });
  }
  let actionFailure;
  await assert.rejects(transport.request("/session/private-capacity-session/actions", "POST",
    {privateValue:"private-capacity-body"}), error => {
    actionFailure = error.diagnostic;
    assert.equal(actionFailure.reason, "connection-lost");
    assert.equal(actionFailure.operation, "actions");
    return true;
  });
  await assert.rejects(transport.request("/session/private-capacity-session/screenshot"), error => {
    assert.equal(error.diagnostic.reason, "http-rejected");
    assert.equal(error.diagnostic.webdriverError, "no such window");
    return true;
  });
  const evidence = transport.snapshot();
  assert.equal(received, 20);
  assert.equal(receivedPosts, 1);
  assert.equal(evidence.totalRequests, 20);
  assert.equal(evidence.timeoutMs, 15000);
  assert.equal(evidence.failures.length, 16);
  assert.deepEqual(evidence.failures.map(failure => failure.sequence), Array.from({length:16}, (_, index) => index + 5));
  assert.deepEqual(evidence.failures.find(failure => failure.sequence === 19), actionFailure);
  assert.equal(evidence.failures.at(-1).operation, "screenshot");
  assert.equal(evidence.failures.at(-1).webdriverError, "no such window");
  const encoded = JSON.stringify(evidence);
  for (const secret of [origin, "private-capacity-session", "private-capacity-body", privateText])
    assert.equal(encoded.includes(secret), false);
});


test("First-failure observation runs once before rejection and probes status on a new read-only connection", async context => {
  let posts = 0, statusReads = 0, observations = 0, firstRemotePort, statusRemotePort;
  const {origin} = await serverFixture(context, (request, response) => {
    request.resume();
    if (request.method === "POST") {
      posts += 1; firstRemotePort ??= request.socket.remotePort; request.socket.destroy(); return;
    }
    assert.equal(request.method, "GET");
    assert.equal(request.url, "/status");
    statusReads += 1; statusRemotePort = request.socket.remotePort;
    response.end(JSON.stringify({value:{ready:false,message:"private-health-body"}}));
  });
  const transport = createWebDriverTransport({origin,readLifecycle});
  let health;
  transport.observeFirstFailure(async ({diagnostic,signal}) => {
    observations += 1;
    assert.equal(diagnostic.operation,"actions");
    health = await transport.probeStatus({signal});
  });
  for (let index=0;index<2;index+=1) {
    await assert.rejects(transport.request("/session/private-observer-session/actions","POST",{secret:"fixture-private-observer-body"}),error=>{
      assert.equal(error.diagnostic.reason,"connection-lost"); return true;
    });
  }
  assert.equal(posts,2); assert.equal(statusReads,1); assert.equal(observations,1);
  assert.notEqual(firstRemotePort,statusRemotePort);
  assert.equal(health.available,true); assert.equal(health.ready,false);
  assert.equal(transport.snapshot().totalRequests,2);
  assert.deepEqual(transport.snapshot().firstFailureObservation,{called:true,completed:true,reason:"completed"});
  const encoded=JSON.stringify(health)+JSON.stringify(transport.snapshot());
  for(const secret of [origin,"private-health-body","private-observer-session","fixture-private-observer-body"])
    assert.equal(encoded.includes(secret),false);
});

test("First-failure observer exceptions cannot replace the original failure or replay its command", async context=>{
  let posts=0;
  const {origin}=await serverFixture(context,request=>{posts+=1;request.resume();request.socket.destroy();});
  const transport=createWebDriverTransport({origin,readLifecycle});
  transport.observeFirstFailure(()=>{throw new Error("private-observer-exception");});
  await assert.rejects(transport.request("/session/private-session/actions","POST",{}),error=>{
    assert.equal(error.diagnostic.reason,"connection-lost");
    assert.equal(error.message.includes("private-observer-exception"),false);return true;
  });
  assert.equal(posts,1);
  assert.deepEqual(transport.snapshot().firstFailureObservation,{called:true,completed:false,reason:"observer-failed"});
});

test("Fresh status probes bound output and preserve cancellation without response content", async context=>{
  let requests=0;
  const {origin}=await serverFixture(context,(request,response)=>{
    request.resume();requests+=1;
    response.end(requests===1?"not-private-json":"private-large-response".repeat(1000));
  });
  const transport=createWebDriverTransport({origin,readLifecycle});
  const malformed=await transport.probeStatus();
  assert.equal(malformed.reason,"invalid-json");
  const large=await transport.probeStatus();
  assert.equal(large.reason,"output-limit");
  const cancellation=new AbortController();cancellation.abort(new Error("private-cancel"));
  const cancelled=await transport.probeStatus({signal:cancellation.signal});
  assert.equal(cancelled.reason,"probe-cancelled");
  assert.equal(cancelled.available,false);
  assert.equal(requests,2);
  assert.equal(transport.snapshot().totalRequests,0);
  assert.equal(transport.snapshot().failures.length,0);
  const encoded=JSON.stringify([malformed,large,cancelled]);
  for(const secret of [origin,"not-private-json","private-large-response","private-cancel"])
    assert.equal(encoded.includes(secret),false);
});

test("A fresh status probe has the unchanged absolute 15 second ceiling", {timeout:22000}, async context=>{
  let requests=0;
  const {origin}=await serverFixture(context,request=>{requests+=1;request.resume();});
  const transport=createWebDriverTransport({origin,readLifecycle});
  const result=await transport.probeStatus();
  assert.equal(result.available,false);
  assert.equal(result.reason,"request-timed-out");
  assert.equal(result.timeoutMs,15000);
  assert.ok(result.elapsedMs>=14900&&result.elapsedMs<20000);
  assert.equal(requests,1);
});


test("Each successful command uses a distinct connection and sends the exact UTF-8 POST body once", async context=>{
  const ports=[],records=[];
  const {origin}=await serverFixture(context,(request,response)=>{
    const chunks=[];request.on("data",chunk=>chunks.push(chunk));
    request.on("end",()=>{
      records.push({method:request.method,path:request.url,connection:request.headers.connection,
        bytes:Number(request.headers["content-length"]),body:Buffer.concat(chunks).toString("utf8")});
      ports.push(request.socket.remotePort);
      response.setHeader("content-type","application/json");
      response.write('{"value":');
      response.end('{"accepted":true}}');
    });
  });
  const transport=createWebDriverTransport({origin,readLifecycle});
  const body={text:"真实 UTF-8 body\nwith newline",nested:{count:1}};
  for(let index=0;index<2;index+=1)
    assert.deepEqual(await transport.request("/session/private-utf8-session/actions","POST",body),{accepted:true});
  assert.equal(records.length,2);
  assert.equal(new Set(ports).size,2);
  for(const record of records){
    assert.equal(record.method,"POST");assert.equal(record.path,"/session/private-utf8-session/actions");
    assert.equal(record.connection,"close");
    assert.equal(record.body,JSON.stringify(body));
    assert.equal(record.bytes,Buffer.byteLength(JSON.stringify(body),"utf8"));
  }
  const circular={privateValue:"private-circular-body"};circular.self=circular;
  await assert.rejects(transport.request("/session/private-utf8-session/actions","POST",circular),error=>{
    assert.equal(error.diagnostic.phase,"request-body");
    assert.equal(error.diagnostic.reason,"request-body-unavailable");
    assert.equal(error.message.includes("private-circular-body"),false);return true;
  });
  assert.equal(records.length,2);
  assert.equal(transport.snapshot().connectionMode,"single-command-no-reuse");
  assert.equal(transport.snapshot().responseLimitBytes,32*1024*1024);
});

test("Command response bodies distinguish a broken stream from the 32 MiB output limit", async context=>{
  let received=0;
  const {origin}=await serverFixture(context,(request,response)=>{
    request.resume();received+=1;response.on("error",()=>undefined);
    response.setHeader("content-type","application/json");
    if(received===1){
      response.write('{"value":"private-partial-response');
      setTimeout(()=>request.socket.destroy(),30);
    }else response.end(Buffer.alloc(32*1024*1024+1,120));
  });
  const transport=createWebDriverTransport({origin,readLifecycle});
  await assert.rejects(transport.request("/session/private-stream-session/window/rect"),error=>{
    assert.equal(error.diagnostic.phase,"response-body");
    assert.equal(error.diagnostic.reason,"connection-lost");
    assert.equal(error.diagnostic.httpStatus,200);
    assert.ok(error.diagnostic.responseBytes>0);
    assert.equal(error.message.includes("private-partial-response"),false);return true;
  });
  await assert.rejects(transport.request("/session/private-stream-session/screenshot"),error=>{
    assert.equal(error.diagnostic.phase,"response-body");
    assert.equal(error.diagnostic.reason,"output-limit");
    assert.ok(error.diagnostic.responseBytes>32*1024*1024);
    assert.equal(error.message.includes("private-stream-session"),false);return true;
  });
  assert.equal(received,2);
});

test("An in-flight command cancellation aborts its one owned request without replay", async context=>{
  const cancellation=new AbortController();let received=0;
  const {origin}=await serverFixture(context,(request,response)=>{
    request.resume();received+=1;
    response.write('{"value":');
    setTimeout(()=>cancellation.abort(new Error("private-active-cancellation")),30);
  });
  const transport=createWebDriverTransport({origin,readLifecycle,signal:cancellation.signal});
  await assert.rejects(transport.request("/session/private-cancel-session/actions","POST",{privateBody:"secret"}),error=>{
    assert.equal(error.diagnostic.reason,"lifetime-aborted");
    assert.equal(error.diagnostic.parentAborted,true);
    assert.equal(error.diagnostic.requestTimedOut,false);
    assert.ok(error.diagnostic.elapsedMs<5000);
    assert.equal(error.message.includes("private-active-cancellation"),false);return true;
  });
  assert.equal(received,1);
});

test("The command deadline covers the complete response despite ongoing body chunks", {timeout:22000}, async context=>{
  let received=0,bodyTimer,bodyChunks=0;
  const {origin}=await serverFixture(context,(request,response)=>{
    request.resume();received+=1;response.write('{"value":');
    bodyTimer=setInterval(()=>{bodyChunks+=1;response.write(" ");},3000);bodyTimer.unref();
    response.on("close",()=>clearInterval(bodyTimer));
  });
  context.after(()=>clearInterval(bodyTimer));
  const transport=createWebDriverTransport({origin,readLifecycle});
  await assert.rejects(transport.request("/session/private-deadline-session/window/rect"),error=>{
    assert.equal(error.diagnostic.reason,"request-timed-out");
    assert.equal(error.diagnostic.phase,"response-body");
    assert.equal(error.diagnostic.requestTimedOut,true);
    assert.equal(error.diagnostic.httpStatus,200);
    assert.ok(bodyChunks>=3);
    assert.ok(error.diagnostic.responseBytes>=12);
    assert.ok(error.diagnostic.elapsedMs>=14900&&error.diagnostic.elapsedMs<20000);return true;
  });
  assert.equal(received,1);
});
