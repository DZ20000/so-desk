import { request as httpRequest } from "node:http";

const CAUSE_CODES = new Set([
  "ECONNREFUSED", "ECONNRESET", "EPIPE", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH",
  "ENOTFOUND", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT", "UND_ERR_ABORTED", "ERR_STREAM_PREMATURE_CLOSE",
]);
const SIGNALS = new Set(["SIGTERM", "SIGKILL", "SIGINT", "SIGBREAK", "SIGHUP", "SIGABRT", "SIGSEGV"]);
const W3C_ERRORS = new Set(["invalid session id", "no such window", "no such element",
  "stale element reference", "unknown error", "timeout", "script timeout", "invalid argument",
  "session not created", "unexpected alert open", "disconnected"]);
const elapsed = start => Math.max(0, Math.round(performance.now() - start));
const integer = value => Number.isSafeInteger(value) ? value : null;

function causeCode(error) {
  const pending = [error], seen = new Set();
  for (let count = 0; pending.length > 0 && count < 8; count += 1) {
    const current = pending.shift();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    if (CAUSE_CODES.has(current.code)) return current.code;
    if (current.cause) pending.push(current.cause);
    if (Array.isArray(current.errors)) pending.push(...current.errors.slice(0, 4));
  }
  return null;
}

function operation(path, method) {
  if (path === "/status") return "driver-status";
  if (path === "/session") return "session-create";
  if (/^\/session\/[^/]+$/u.test(path)) return method === "DELETE" ? "session-delete" : "session";
  const suffix = path.replace(/^\/session\/[^/]+/u, "");
  const known = new Map([["/url", "url"], ["/window/rect", "window-rect"],
    ["/execute/sync", "execute-sync"], ["/execute/async", "execute-async"],
    ["/screenshot", "screenshot"], ["/actions", "actions"], ["/log", "browser-log"]]);
  if (known.has(suffix)) return known.get(suffix);
  return suffix.startsWith("/element/") || suffix === "/element" ? "element-command" : "other-command";
}

/** Only the child handle created by the launcher is observed; no process lookup or mutation. */
export function observeDriverProcess(child) {
  const started = performance.now(), spawnedAt = new Date().toISOString();
  let spawnObserved = false, exitObserved = false, closed = false, launchErrorCode = null;
  let exitCode = null, exitSignal = null, exitAfterMs = null, closeAfterMs = null;
  child.once("spawn", () => { spawnObserved = true; });
  child.on("error", error => {
    launchErrorCode = ["ENOENT", "EACCES", "EPERM"].includes(error?.code) ? error.code : "other";
  });
  child.once("exit", (code, signal) => {
    exitObserved = true; exitCode = integer(code);
    exitSignal = SIGNALS.has(signal) ? signal : signal == null ? null : "other";
    exitAfterMs = elapsed(started);
  });
  child.once("close", (code, signal) => {
    closed = true; exitCode = integer(code);
    exitSignal = SIGNALS.has(signal) ? signal : signal == null ? null : "other";
    closeAfterMs = elapsed(started);
  });
  return () => ({
    processId: integer(child.pid), parentProcessId: process.pid, spawnedAt,
    ageMs: elapsed(started), spawnObserved, exitObserved, closed, launchErrorCode,
    exitCode: exitCode ?? integer(child.exitCode),
    signal: exitSignal ?? (SIGNALS.has(child.signalCode) ? child.signalCode : child.signalCode == null ? null : "other"),
    exitAfterMs, closeAfterMs,
  });
}


/** A separate, single-use connection asks only for driver health, never session state. */
async function probeOwnedStatus(origin, parentSignal, readLifecycle, signal) {
  const started = performance.now(), timeout = AbortSignal.timeout(15_000);
  const cancellation = AbortSignal.any([timeout, ...[parentSignal, signal].filter(Boolean)]);
  return new Promise(resolve => {
    let settled = false, bytes = 0, status = null;
    const chunks = [];
    const finish = (available, reason, extra = {}) => {
      if (settled) return;
      settled = true;
      resolve({available, reason, elapsedMs: elapsed(started), timeoutMs: 15_000,
        httpStatus: status, ...extra, driver: readLifecycle(), privatePayloadsIncluded: false});
    };
    const unavailable = error => {
      const code = causeCode(error);
      const reason = parentSignal?.aborted ? "lifetime-aborted" : timeout.aborted ? "request-timed-out"
        : signal?.aborted ? "probe-cancelled" : code === "ECONNREFUSED" ? "connection-refused"
        : ["ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "ERR_STREAM_PREMATURE_CLOSE"].includes(code) ? "connection-lost"
        : "status-unavailable";
      finish(false, reason, {causeCode: code});
    };
    let request;
    try {
      request = httpRequest(origin + "/status", {
        method: "GET", agent: false, signal: cancellation,
        headers: {accept: "application/json"},
      }, response => {
        status = integer(response.statusCode);
        response.on("error", unavailable);
        response.on("data", chunk => {
          bytes += chunk.length;
          if (bytes > 8192) {
            finish(false, "output-limit");
            response.destroy(); request.destroy();
          } else chunks.push(chunk);
        });
        response.on("end", () => {
          if (settled) return;
          if (status < 200 || status > 299) { finish(false, "http-rejected"); return; }
          let parsed;
          try { parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
          catch { finish(false, "invalid-json"); return; }
          if (typeof parsed?.value?.ready !== "boolean") { finish(false, "invalid-shape"); return; }
          finish(true, "available", {ready: parsed.value.ready});
        });
      });
      request.on("error", unavailable);
      request.end();
    } catch (error) { request?.destroy(); unavailable(error); }
  });
}


const COMMAND_RESPONSE_LIMIT = 32 * 1024 * 1024;

/** One command owns one connection; neither sockets nor failed operations are reused. */
function commandResponse({origin,path,method,body,signal,onHeaders,onBytes}) {
  return new Promise((resolve,reject)=>{
    let settled=false,bytes=0,request;
    const chunks=[],fail=error=>{if(!settled){settled=true;reject(error);}};
    try {
      request=httpRequest(origin+path,{
        method,agent:false,signal,
        headers:{"content-type":"application/json",connection:"close",
          ...(body===undefined?{}:{"content-length":body.length})},
      },response=>{
        onHeaders(response.statusCode);
        response.on("error",fail);
        response.on("aborted",()=>fail(Object.assign(new Error("WebDriver response ended prematurely."),{code:"ECONNRESET"})));
        response.on("data",chunk=>{
          if(settled)return;
          bytes+=chunk.length;onBytes(bytes);
          if(bytes>COMMAND_RESPONSE_LIMIT){
            fail(Object.assign(new Error("WebDriver response exceeded its byte limit."),{code:"ERR_WEBDRIVER_RESPONSE_TOO_LARGE"}));
            response.destroy();request.destroy();
          }else chunks.push(chunk);
        });
        response.on("end",()=>{
          if(settled)return;
          settled=true;resolve(Buffer.concat(chunks,bytes));
        });
      });
      request.on("error",fail);
      request.end(body);
    }catch(error){request?.destroy();fail(error);}
  });
}

/** One independent HTTP request per command. Diagnostics deliberately omit URL, session, headers, body and raw cause. */
export function createWebDriverTransport({ origin, signal, readLifecycle }) {
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/u.test(origin) || typeof readLifecycle !== "function") {
    throw new Error("WebDriver transport requires its owned loopback origin and child observer.");
  }
  let requests = 0, lastSuccess = null, failureObserver = null, observation = null;
  const failures = [];
  const snapshot = () => ({
    schemaVersion: "scr.webdriver-transport/v1", timeoutMs: 15_000,
    transport: "node:http", connectionMode: "single-command-no-reuse", responseLimitBytes: COMMAND_RESPONSE_LIMIT,
    totalRequests: requests, lastSuccess, failures: [...failures], driver: readLifecycle(),
    privatePayloadsIncluded: false, firstFailureObservation: observation === null ? null : {...observation},
  });
  const observeFirstFailure = callback => {
    if (typeof callback !== "function" || failureObserver !== null || observation !== null) {
      throw new Error("A first-failure observer can be registered only once per owned driver.");
    }
    failureObserver = callback;
    observation = {called:false,completed:false,reason:null};
    return () => { if (failureObserver === callback) failureObserver = null; };
  };
  const notifyFirstFailure = async diagnostic => {
    if (failureObserver === null) return;
    const callback = failureObserver;
    failureObserver = null;
    observation.called = true;
    const cancellation = new AbortController();
    const timer = setTimeout(() => cancellation.abort(), 15_000);
    const onAbort = () => cancellation.abort();
    signal?.addEventListener("abort", onAbort, {once:true});
    if (signal?.aborted) cancellation.abort();
    let abortListener;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => callback({diagnostic:structuredClone(diagnostic),signal:cancellation.signal}))
          .then(() => "completed", () => "observer-failed"),
        new Promise(resolve => {
          abortListener = () => resolve(signal?.aborted ? "lifetime-aborted" : "observer-timed-out");
          if (cancellation.signal.aborted) abortListener();
          else cancellation.signal.addEventListener("abort", abortListener, {once:true});
        }),
      ]);
      observation.completed = result === "completed"; observation.reason = result;
    } finally {
      clearTimeout(timer); signal?.removeEventListener("abort", onAbort);
      if (abortListener) cancellation.signal.removeEventListener("abort", abortListener);
      cancellation.abort();
    }
  };
  const request = async (path, method = "GET", body) => {
    const started = performance.now(), sequence = ++requests, timeout = AbortSignal.timeout(15_000);
    const name = operation(path, method);
    let phase = "request-body", status = null, rejection = null, webdriverError = null, responseBytes = 0, deadlineExceeded = false;
    try {
      const encodedBody = body === undefined ? undefined : Buffer.from(JSON.stringify(body),"utf8");
      phase = "request";
      const response = await commandResponse({
        origin,path,method,body:encodedBody,
        signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
        onHeaders: value => {status=integer(value);phase="response-body";},
        onBytes: value => {responseBytes=value;},
      });
      phase = "response-json";
      const result = JSON.parse(response.toString("utf8"));
      deadlineExceeded = performance.now() - started >= 15_000;
      if (timeout.aborted || deadlineExceeded || signal?.aborted) throw new Error("The WebDriver command deadline or cancellation was reached.");
      phase = "protocol";
      const ok = status >= 200 && status <= 299;
      if (!ok) {
        rejection = "http-rejected";
        webdriverError = W3C_ERRORS.has(result.value?.error) ? result.value.error : result.value?.error ? "other" : null;
        throw new Error("WebDriver rejected the operation.");
      }
      lastSuccess = { sequence, operation: name, method: ["GET", "POST", "DELETE"].includes(method) ? method : "other",
        elapsedMs: elapsed(started), status, responseBytes };
      return result.value;
    } catch (error) {
      const code = causeCode(error), parentAborted = signal?.aborted === true, timedOut = timeout.aborted || deadlineExceeded || performance.now() - started >= 15_000;
      const reason = parentAborted ? "lifetime-aborted" : timedOut ? "request-timed-out"
        : rejection ?? (error?.code === "ERR_WEBDRIVER_RESPONSE_TOO_LARGE" ? "output-limit"
        : phase === "response-json" && error instanceof SyntaxError ? "invalid-json"
        : code === "ECONNREFUSED" ? "connection-refused"
        : ["ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "ERR_STREAM_PREMATURE_CLOSE"].includes(code) ? "connection-lost"
        : ["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"].includes(code) ? "transport-timed-out"
        : phase === "request-body" ? "request-body-unavailable" : phase === "request" ? "request-unavailable" : "response-unavailable");
      const diagnostic = { sequence, operation: name, method: ["GET", "POST", "DELETE"].includes(method) ? method : "other",
        phase, reason, causeCode: code, elapsedMs: elapsed(started), parentAborted, requestTimedOut: timedOut,
        httpStatus: status, webdriverError, responseBytes, driver: readLifecycle(), lastSuccess };
      // Keep the triggering command alongside later diagnostic failures.
      failures.push(diagnostic);
      if (failures.length > 16) failures.shift();
      await notifyFirstFailure(diagnostic);
      throw Object.assign(new Error("WebView2 WebDriver request failed (" + reason + "). Transport diagnostics: " + JSON.stringify(diagnostic)), {
        code: "WEBVIEW2_DRIVER_" + reason.replaceAll("-", "_").toUpperCase(), diagnostic,
      });
    }
  };
  return { request, snapshot, observeFirstFailure,
    probeStatus: ({signal: probeSignal} = {}) => probeOwnedStatus(origin, signal, readLifecycle, probeSignal) };
}
