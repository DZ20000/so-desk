import { spawn } from "node:child_process";
import { join, win32 } from "node:path";
import { observeDriverProcess } from "./ui-acceptance-driver-transport.mjs";
import { stopOwnedAcceptanceChild } from "./ui-acceptance-child-lifecycle.mjs";
import { nativeWindowProbeFailure, nativeWindowProbeFunctions, nativeWindowProbeTypeDefinition, validateNativeWindow } from "./ui-acceptance-webdriver.mjs";

const PHASES = new Set(["launch", "compile", "identity", "query-identity", "win32-read", "ready", "closed"]);
const STARTUP_TIMEOUT = 15_000;
const QUERY_TIMEOUT = 8_000;
const OUTPUT_LIMIT = 65_536;

function expectedIdentity(processId, expected) {
  if (!Number.isSafeInteger(processId) || processId < 1 ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/u.test(expected?.startedAt ?? "") ||
      !Number.isFinite(Date.parse(expected.startedAt)) || typeof expected.executable !== "string" ||
      !win32.isAbsolute(expected.executable) || win32.normalize(expected.executable) !== expected.executable ||
      /[\0\r\n]/u.test(expected.executable)) throw new Error("Invalid native reader process identity.");
}

/** The held process handle prevents a recycled PID from satisfying a later query. */
export function nativeWindowReaderScript(processId, expected) {
  expectedIdentity(processId, expected);
  const quote = value => value.replaceAll("'", "''");
  return [
    "$ErrorActionPreference='Stop'",
    "function Write-ReaderMessage($value) { [Console]::Out.WriteLine(($value|ConvertTo-Json -Depth 8 -Compress)); [Console]::Out.Flush() }",
    "Write-ReaderMessage @{sequence=0;kind='phase';phase='compile'}",
    "Add-Type -TypeDefinition @'",
    nativeWindowProbeTypeDefinition(),
    "public static class AcceptanceReaderIdentity {",
    " [System.Runtime.InteropServices.DllImport(\"kernel32.dll\",SetLastError=true)] public static extern System.IntPtr OpenProcess(uint access,bool inherit,uint processId);",
    " [System.Runtime.InteropServices.DllImport(\"kernel32.dll\")] public static extern uint GetProcessId(System.IntPtr handle);",
    " [System.Runtime.InteropServices.DllImport(\"kernel32.dll\")] public static extern uint WaitForSingleObject(System.IntPtr handle,uint milliseconds);",
    " [System.Runtime.InteropServices.DllImport(\"kernel32.dll\")] public static extern bool CloseHandle(System.IntPtr handle);",
    " [System.Runtime.InteropServices.DllImport(\"kernel32.dll\")] private static extern bool GetProcessTimes(System.IntPtr handle,out long created,out long exited,out long kernel,out long user);",
    " [System.Runtime.InteropServices.DllImport(\"kernel32.dll\",CharSet=System.Runtime.InteropServices.CharSet.Unicode)] private static extern bool QueryFullProcessImageName(System.IntPtr handle,uint flags,System.Text.StringBuilder name,ref uint size);",
    " public static long CreationTime(System.IntPtr handle) { long created,exited,kernel,user; if(!GetProcessTimes(handle,out created,out exited,out kernel,out user)||created<=0)throw new System.InvalidOperationException(\"identity-mismatch\"); return created; }",
    " public static string Executable(System.IntPtr handle) { var name=new System.Text.StringBuilder(32768); uint size=32768; if(!QueryFullProcessImageName(handle,0,name,ref size))throw new System.InvalidOperationException(\"identity-mismatch\"); return name.ToString(); }",
    "}",
    "'@",
    nativeWindowProbeFunctions(processId),
    "Write-ReaderMessage @{sequence=0;kind='phase';phase='identity'}",
    "Import-Module (Join-Path $PSHOME 'Modules\\CimCmdlets\\CimCmdlets.psd1')",
    "$held=[AcceptanceReaderIdentity]::OpenProcess(0x00101000,$false,[uint32]" + processId + ")",
    "function Assert-HeldProcess {",
    " if($held-eq[IntPtr]::Zero -or [AcceptanceReaderIdentity]::GetProcessId($held)-ne" + processId +
      " -or [AcceptanceReaderIdentity]::WaitForSingleObject($held,0)-ne258){throw 'identity-mismatch'}",
    "}",
    "function Assert-ReaderIdentity {",
    " Assert-HeldProcess",
    " $identity=Get-CimInstance Win32_Process -Filter 'ProcessId=" + processId + "' -Property ProcessId,CreationDate,ExecutablePath",
    " if($null-eq$identity -or $identity.ProcessId-ne" + processId +
      " -or $identity.CreationDate.ToUniversalTime().ToString('o')-cne'" + quote(expected.startedAt) +
      "' -or -not[string]::Equals($identity.ExecutablePath,'" + quote(expected.executable) +
      "',[StringComparison]::OrdinalIgnoreCase)){throw 'identity-mismatch'}",
    " Assert-HeldProcess",
    "}",
    "function Assert-QueryIdentity {",
    " Assert-HeldProcess",
    " if([AcceptanceReaderIdentity]::CreationTime($held)-ne$created -or -not[string]::Equals([AcceptanceReaderIdentity]::Executable($held),'" +
      quote(expected.executable) + "',[StringComparison]::OrdinalIgnoreCase)){throw 'identity-mismatch'}",
    " Assert-HeldProcess",
    "}",
    "$sequence=0",
    "try {",
    " Assert-ReaderIdentity",
    // CIM establishes the expected creation-time/path identity while this exact
    // process handle remains live. Subsequent queries compare its native creation
    // timestamp without rounding CIM microseconds or repeating a CIM snapshot.
    " $created=[AcceptanceReaderIdentity]::CreationTime($held)",
    " Assert-QueryIdentity",
    " Write-ReaderMessage @{sequence=0;kind='ready'}",
    " while($null-ne($line=[Console]::In.ReadLine())) {",
    "  if($line.Length-gt64 -or $line-cnotmatch '^([1-9][0-9]{0,14}) ([0-9]{1,16})$'){throw 'invalid-request'}",
    "  $next=[long]$Matches[1];$requestedWindow=[long]$Matches[2]",
    "  if($next-ne($sequence+1) -or $requestedWindow-lt0 -or $requestedWindow-gt9007199254740991){throw 'invalid-request'}",
    "  $sequence=$next",
    "  Write-ReaderMessage @{sequence=$sequence;kind='phase';phase='query-identity'}",
    "  Assert-QueryIdentity",
    "  $window=$(if($requestedWindow-eq0){(Get-Process -Id " + processId + ").MainWindowHandle}else{[IntPtr]::new($requestedWindow)})",
    "  Write-ReaderMessage @{sequence=$sequence;kind='phase';phase='win32-read'}",
    "  $value=Read-OwnedNativeWindow $window|ConvertFrom-Json",
    "  Assert-HeldProcess",
    "  Write-ReaderMessage @{sequence=$sequence;kind='window';value=$value}",
    " }",
    "} catch {",
    " $reason=$(if($_.Exception.Message-eq'identity-mismatch'){'identity-mismatch'}else{'probe-rejected'})",
    " Write-ReaderMessage @{sequence=$sequence;kind='rejected';reason=$reason}",
    " exit 1",
    "} finally { if($held-ne[IntPtr]::Zero){[void][AcceptanceReaderIdentity]::CloseHandle($held)} }",
  ].join("\n");
}

/** One read-only helper per run: compilation is startup work, each fresh query keeps its own 8 s deadline. */
export async function startNativeWindowReader(processId, expected, environment, signal) {
  const script = nativeWindowReaderScript(processId, expected);
  if (signal?.aborted) throw nativeWindowProbeFailure(undefined, 0);
  const powershell = join(environment.SystemRoot ?? environment.SYSTEMROOT ?? "C:\\Windows",
    "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const env = { ...Object.fromEntries(Object.entries(environment).filter(([key]) => key.toLowerCase() !== "psmodulepath")),
    PSModulePath: join(powershell, "..", "Modules") };
  const child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-Command", script],
    { env, windowsHide: true, shell: false, stdio: ["pipe", "pipe", "pipe"] });
  const lifecycle = observeDriverProcess(child);
  let phase = "launch", sequence = 0, pending = null, fatal = null, closing = false, closePromise;
  let buffer = "", errorBytes = 0, queries = 0;
  const snapshot = () => ({ schemaVersion: "scr.native-window-reader/v1", phase, queries,
    startupTimeoutMs: STARTUP_TIMEOUT, queryTimeoutMs: QUERY_TIMEOUT, helper: lifecycle() });
  const fail = (error, reason) => {
    if (closing || fatal) return;
    const elapsedMs = pending ? performance.now() - pending.started : 0;
    fatal = Object.assign(nativeWindowProbeFailure(error, elapsedMs, reason),
      { probePhase: phase, reader: snapshot() });
    if (pending) { clearTimeout(pending.timer); const reject = pending.reject; pending = null; reject(fatal); }
  };
  const acceptLine = line => {
    let message;
    try { message = JSON.parse(line); } catch (error) { fail(error); return; }
    if (!pending || !Number.isSafeInteger(message?.sequence) || message.sequence !== pending.sequence) {
      fail(undefined, "invalid-shape"); return;
    }
    if (message.kind === "phase" && PHASES.has(message.phase)) { phase = message.phase; return; }
    if (message.kind === "rejected") {
      fail(undefined, message.reason === "identity-mismatch" ? "identity-mismatch" : undefined); return;
    }
    if (message.kind !== pending.kind) { fail(undefined, "invalid-shape"); return; }
    const operation = pending;
    clearTimeout(operation.timer); pending = null;
    phase = "ready";
    operation.resolve(message.value);
  };
  child.stdout.on("data", chunk => {
    if (closing || fatal) return;
    buffer += chunk.toString("utf8");
    if (Buffer.byteLength(buffer) > OUTPUT_LIMIT) {
      fail({ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }); return;
    }
    let newline;
    while (!fatal && (newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).replace(/\r$/u, ""); buffer = buffer.slice(newline + 1); acceptLine(line);
    }
  });
  child.stderr.on("data", chunk => { errorBytes += chunk.length;
    if (errorBytes > OUTPUT_LIMIT) fail({ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" });
  });
  child.stdin.on("error", error => fail(error));
  child.on("error", error => fail(error));
  child.on("exit", code => { if (!closing) fail(Number.isSafeInteger(code) && code !== 0 ? { code } : undefined); });
  const onAbort = () => fail(undefined);
  signal?.addEventListener("abort", onAbort, { once: true });
  const wait = (requestSequence, kind, timeoutMs) => new Promise((resolve, reject) => {
    pending = { sequence: requestSequence, kind, resolve, reject, started: performance.now(),
      timer: setTimeout(() => fail({ code: "ETIMEDOUT" }), timeoutMs) };
  });
  const close = () => closePromise ??= (async () => {
    const active = pending;
    if (active) { clearTimeout(active.timer); pending = null; active.reject(nativeWindowProbeFailure(undefined, performance.now() - active.started)); }
    closing = true;
    signal?.removeEventListener("abort", onAbort);
    child.stdin.end();
    const observation = await stopOwnedAcceptanceChild(child, lifecycle, { graceMs: 1000 });
    phase = "closed";
    return observation;
  })();
  try {
    await wait(0, "ready", STARTUP_TIMEOUT);
    return {
      diagnostics: snapshot, close,
      async read(windowId) {
        if (closing || fatal || signal?.aborted) throw fatal ?? nativeWindowProbeFailure(undefined, 0);
        if (pending) throw new Error("A native window query is already in progress.");
        if (windowId !== undefined && (!Number.isSafeInteger(windowId) || windowId < 1)) {
          throw new Error("Invalid native window probe identity.");
        }
        const started = performance.now();
        phase = "query-identity";
        const reply = wait(++sequence, "window", QUERY_TIMEOUT);
        child.stdin.write(sequence + " " + (windowId ?? 0) + "\n");
        const value = await reply;
        const verified = validateNativeWindow(value, processId, windowId, performance.now() - started);
        queries += 1;
        return verified;
      },
    };
  } catch (error) {
    try { error.childExitObservation = await close(); }
    catch (cleanupError) { error.childExitObservation = cleanupError.childExitObservation; }
    throw error;
  }
}
