// Windows process effects for one locally pinned maintenance transaction. Not an MCP entry point.
import { spawnSync } from "node:child_process";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { imageFile, plainImageDirectory, requireImage } from "./upgrade-image.mjs";
import { windowsPowerShellEnvironment } from "./windows-powershell-environment.mjs";

// Win32 process flags and creation-time Job assignment: Microsoft Learn process-creation-flags and UpdateProcThreadAttribute.
const NATIVE_SOURCE = String.raw`
using System;
using System.Text;
using System.IO;
using System.Diagnostics;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Cryptography;

public static class UpgradeProcessNative {
  [StructLayout(LayoutKind.Sequential)] struct Basic { public IntPtr Reserved1, Peb, Reserved2a, Reserved2b, Id, ParentId; }
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int kind, ref Basic info, int bytes, out int returned);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder path, ref int size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool ProcessIdToSessionId(int pid, out int session);
  [DllImport("kernel32.dll", SetLastError=true)] internal static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access,bool inherit,int pid);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
  // Identity observation never asks for termination, VM, or full-process rights.
  // Keep this native handle open through the whole tree capture to prevent PID reuse.
  public sealed class ObservedProcess : IDisposable {
    IntPtr handle; readonly int pid;
    internal ObservedProcess(int id,IntPtr value) { pid=id;handle=value; }
    public int Id { get { return pid; } }
    public IntPtr Handle { get { if(handle==IntPtr.Zero)throw new ObjectDisposedException("ObservedProcess");return handle; } }
    public bool HasExited { get { uint code;if(!GetExitCodeProcess(Handle,out code))throw new Win32Exception();return code!=259; } }
    public void Dispose() { if(handle!=IntPtr.Zero){CloseHandle(handle);handle=IntPtr.Zero;} }
  }
  public static ObservedProcess OpenObservedProcess(int pid) {
    IntPtr handle=OpenProcess(0x1000,false,pid); // PROCESS_QUERY_LIMITED_INFORMATION
    if(handle==IntPtr.Zero) { int error=Marshal.GetLastWin32Error();if(error==87)return null;throw new Win32Exception(error); }
    return new ObservedProcess(pid,handle);
  }

  public static int Parent(IntPtr process) { Basic info=new Basic(); int n; if(NtQueryInformationProcess(process,0,ref info,Marshal.SizeOf(typeof(Basic)),out n)!=0) throw new InvalidOperationException("PROCESS_PARENT_UNAVAILABLE"); return checked((int)info.ParentId.ToInt64()); }
  public static string PathOf(IntPtr process) { int n=32768; StringBuilder value=new StringBuilder(n); if(!QueryFullProcessImageName(process,0,value,ref n)) throw new Win32Exception(); return value.ToString(); }
  public static string Born(IntPtr process) { long c,e,k,u; if(!GetProcessTimes(process,out c,out e,out k,out u)) throw new Win32Exception(); return DateTime.FromFileTimeUtc(c).ToString("o"); }
  public static int Session(int pid) { int session; if(!ProcessIdToSessionId(pid,out session)) throw new Win32Exception(); return session; }

  [StructLayout(LayoutKind.Sequential)] struct Startup {
    public int cb; public IntPtr reserved, desktop, title; public int x,y,xSize,ySize,xChars,yChars,fill,flags;
    public short show, reservedBytes; public IntPtr reservedData, input, output, error;
  }
  [StructLayout(LayoutKind.Sequential)] struct StartupEx { public Startup startup; public IntPtr attributes; }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public int pid, tid; }
  [StructLayout(LayoutKind.Sequential)] struct BasicLimit {
    public long processTime,jobTime; public uint flags; public UIntPtr minWorking,maxWorking;
    public uint activeLimit; public UIntPtr affinity; public uint priority,scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct Io { public ulong readOps,writeOps,otherOps,readBytes,writeBytes,otherBytes; }
  [StructLayout(LayoutKind.Sequential)] struct ExtendedLimit { public BasicLimit basic; public Io io; public UIntPtr processMemory,jobMemory,peakProcess,peakJob; }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr security,string name);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,ref ExtendedLimit info,uint size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr bytes);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previous,IntPtr returned);
  [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcess(string executable,StringBuilder command,IntPtr processSecurity,IntPtr threadSecurity,bool inherit,uint flags,IntPtr environment,string directory,ref StartupEx startup,out ProcessInfo process);
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateProcess(IntPtr process,uint code);
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint milliseconds);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateFile(string path,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
  static void Limit(IntPtr job,uint flags) { ExtendedLimit limit=new ExtendedLimit(); limit.basic.flags=flags; if(!SetInformationJobObject(job,9,ref limit,(uint)Marshal.SizeOf(typeof(ExtendedLimit)))) throw new Win32Exception(); }
  [StructLayout(LayoutKind.Sequential)] struct FileInformation {
    public uint attributes; public System.Runtime.InteropServices.ComTypes.FILETIME created,accessed,written;
    public uint volume,sizeHigh,sizeLow,links,indexHigh,indexLow;
  }
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandle(IntPtr file,out FileInformation info);
  public static FileStream PinnedFile(string path) {
    IntPtr raw=CreateFile(path,0x80000000,1,IntPtr.Zero,3,0x00200000,IntPtr.Zero);
    if(raw==new IntPtr(-1)) throw new Win32Exception();
    Microsoft.Win32.SafeHandles.SafeFileHandle handle=new Microsoft.Win32.SafeHandles.SafeFileHandle(raw,true);
    try {
      FileInformation info; if(!GetFileInformationByHandle(raw,out info)) throw new Win32Exception();
      if((info.attributes&0x410)!=0 || info.links!=1) throw new InvalidOperationException("UNSAFE_PROCESS_PATH");
      return new FileStream(handle,FileAccess.Read);
    } catch { handle.Dispose(); throw; }
  }
  public sealed class DirectoryPins : IDisposable {
    readonly System.Collections.Generic.List<IntPtr> handles=new System.Collections.Generic.List<IntPtr>();
    public DirectoryPins(string directory) {
      try {
        System.Collections.Generic.List<string> paths=new System.Collections.Generic.List<string>();
        for(string path=System.IO.Path.GetFullPath(directory); path!=null; path=System.IO.Path.GetDirectoryName(path)) paths.Add(path);
        paths.Reverse();
        foreach(string path in paths) {
          // Lock each actual directory from the drive root outwards. Attributes-only handles do not prevent rename.
          IntPtr handle=CreateFile(path,0x81,1,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
          if(handle==new IntPtr(-1)) throw new Win32Exception();
          handles.Add(handle);
          FileInformation info; if(!GetFileInformationByHandle(handle,out info)) throw new Win32Exception();
          if((info.attributes&0x10)==0 || (info.attributes&0x400)!=0) throw new InvalidOperationException("UNSAFE_PROCESS_PATH");
        }
      } catch { Dispose(); throw; }
    }
    public void Dispose() { foreach(IntPtr handle in handles) CloseHandle(handle); handles.Clear(); }
  }
  public sealed class PreparedLaunch : IDisposable {
    IntPtr job=IntPtr.Zero; ProcessInfo process; bool resumed=false;
    public int ProcessId { get { return process.pid; } }
    public int ThreadId { get { return process.tid; } }
    public PreparedLaunch(string executable,string directory,string userDataPath) {
      IntPtr list=IntPtr.Zero, jobs=IntPtr.Zero, environment=IntPtr.Zero; bool initialized=false;
      try {
        job=CreateJobObject(IntPtr.Zero,null); if(job==IntPtr.Zero) throw new Win32Exception();
        Limit(job,0x2000); // A launcher crash before a durable receipt kills the unstarted child.
        IntPtr size=IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref size);
        list=Marshal.AllocHGlobal(size); if(!InitializeProcThreadAttributeList(list,1,0,ref size)) throw new Win32Exception(); initialized=true;
        jobs=Marshal.AllocHGlobal(IntPtr.Size); Marshal.WriteIntPtr(jobs,job);
        if(!UpdateProcThreadAttribute(list,0,new IntPtr(0x0002000d),jobs,new IntPtr(IntPtr.Size),IntPtr.Zero,IntPtr.Zero)) throw new Win32Exception();
        StartupEx startup=new StartupEx(); startup.startup.cb=Marshal.SizeOf(typeof(StartupEx)); startup.attributes=list;
        var variables=new System.Collections.Generic.SortedDictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        foreach(System.Collections.DictionaryEntry item in Environment.GetEnvironmentVariables()) variables[(string)item.Key]=(string)item.Value;
        variables["SCR_USER_DATA_PATH"]=userDataPath;
        StringBuilder block=new StringBuilder(); foreach(var item in variables) block.Append(item.Key).Append('=').Append(item.Value).Append('\0');
        block.Append('\0'); environment=Marshal.StringToHGlobalUni(block.ToString());
        // No fallback into the worker's Job. Assignment to our temporary Job is atomic at creation.
        if(!CreateProcess(executable,new StringBuilder("\""+executable+"\" --autostart"),IntPtr.Zero,IntPtr.Zero,false,0x01000000|0x00080000|0x00000004|0x08000000|0x00000400,environment,directory,ref startup,out process)) throw new Win32Exception();
      } catch { Dispose(); throw; }
      finally { if(initialized) DeleteProcThreadAttributeList(list); if(list!=IntPtr.Zero) Marshal.FreeHGlobal(list); if(jobs!=IntPtr.Zero) Marshal.FreeHGlobal(jobs); if(environment!=IntPtr.Zero) Marshal.FreeHGlobal(environment); }
    }
    public void ResumeAfterReceipt() {
      // The receipt now makes this process recoverable by exact identity. Its later children may own their own Jobs.
      Limit(job,0x1000);
      if(ResumeThread(process.thread)==0xffffffff) throw new Win32Exception();
      resumed=true;
    }
    public void Dispose() {
      if(process.process!=IntPtr.Zero && !resumed) { TerminateProcess(process.process,1); WaitForSingleObject(process.process,5000); }
      if(process.thread!=IntPtr.Zero) { CloseHandle(process.thread); process.thread=IntPtr.Zero; }
      if(process.process!=IntPtr.Zero) { CloseHandle(process.process); process.process=IntPtr.Zero; }
      if(job!=IntPtr.Zero) { CloseHandle(job); job=IntPtr.Zero; }
    }
  }
  // A Job owner can terminate another held target between observation and request.
  // A failed request is accepted only after that same handle signals exit.
  public static int RequestStop(IntPtr process) { return TerminateProcess(process,1) ? 0 : Marshal.GetLastWin32Error(); }
  public static void ConfirmStop(IntPtr process,int milliseconds,int requestError) {
    if(Wait(process,milliseconds)) return;
    if(requestError!=0) throw new Win32Exception(requestError);
    throw new InvalidOperationException("OWNED_PROCESS_DID_NOT_EXIT");
  }
  public static bool Wait(IntPtr process,int milliseconds) { uint result=WaitForSingleObject(process,(uint)milliseconds); if(result==0) return true; if(result==258) return false; throw new Win32Exception(); }
  public static string Digest(Stream file) { using(SHA256 hash=SHA256.Create()) return BitConverter.ToString(hash.ComputeHash(file)).Replace("-","").ToLowerInvariant(); }
}
`;
const POWERSHELL = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
function Identity($process) {
  $handle=$process.Handle
  if($process.HasExited){throw 'PROCESS_EXITED_DURING_CAPTURE'}
  [pscustomobject]@{pid=$process.Id;createdAt=[UpgradeProcessNative]::Born($handle);sessionId=[UpgradeProcessNative]::Session($process.Id);executable=[UpgradeProcessNative]::PathOf($handle);parentProcessId=[UpgradeProcessNative]::Parent($handle)}
}
function SameIdentity($actual,$expected) {
  $actual.pid -eq $expected.pid -and $actual.createdAt -eq $expected.createdAt -and $actual.sessionId -eq $expected.sessionId -and $actual.parentProcessId -eq $expected.parentProcessId -and [IO.Path]::GetFullPath($actual.executable).Equals([IO.Path]::GetFullPath($expected.executable),[StringComparison]::OrdinalIgnoreCase)
}
function ProcessOrAbsent([int]$id) {
  try { [Diagnostics.Process]::GetProcessById($id) }
  catch [ArgumentException] { $null }
}
function DurableNew($path,$value) {
  $bytes=[Text.UTF8Encoding]::new($false).GetBytes(($value|ConvertTo-Json -Depth 12 -Compress)+[Environment]::NewLine)
  $file=[IO.File]::Open($path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
  try { $file.Write($bytes,0,$bytes.Length);$file.Flush($true) } finally { $file.Dispose() }
}
function Execute {
  $script:operationStage=[string]$inputValue.operation;$script:operationProcessId=$null
  if($inputValue.operation -eq 'exited'){
    # Recovery needs only birth and exit on the query handle. It deliberately
    # does not repeat path/session/parent capture after those checks have failed.
    $result=@()
    foreach($expected in $inputValue.identities){
      $script:operationProcessId=$expected.pid
      $process=[UpgradeProcessNative]::OpenObservedProcess($expected.pid)
      if($null -eq $process){$result+=,$true;continue}
      try {$result+=,($process.HasExited -or [UpgradeProcessNative]::Born($process.Handle) -ne $expected.createdAt)}
      finally {$process.Dispose()}
    }
    return ,$result
  }
  if($inputValue.operation -eq 'capture'){
    $script:operationProcessId=$inputValue.pid
    $process=[UpgradeProcessNative]::OpenObservedProcess($inputValue.pid)
    if($null -eq $process){return $null}
    try { return (Identity $process) }
    catch {
      # Another holder's handle keeps an exited process openable. Exit is the answer
      # here, so only a process that is still alive may fail this capture.
      if($process.HasExited){return $null}
      throw
    } finally { $process.Dispose() }
  }
  if($inputValue.operation -eq 'tree'){
    $script:operationProcessId=$inputValue.root.pid
    $rootProcess=[UpgradeProcessNative]::OpenObservedProcess($inputValue.root.pid)
    if($null -eq $rootProcess){throw 'PROCESS_ROOT_ABSENT'}
    $held=@()
    try {
      $root=Identity $rootProcess
      if(-not (SameIdentity $root $inputValue.root)){throw 'PROCESS_IDENTITY_CHANGED'}
      $rows=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate)
      $identities=@{};$identities[[string]$root.pid]=$root
      $pending=[Collections.Generic.Queue[int]]::new();$pending.Enqueue($root.pid)
      while($pending.Count -gt 0){
        $parent=$pending.Dequeue()
        $parentCreated=[DateTimeOffset]::Parse($identities[[string]$parent].createdAt).UtcDateTime
        # CIM creation times have microsecond precision; do not exclude a child within that same microsecond.
        $parentCreated=$parentCreated.AddTicks(-($parentCreated.Ticks % 10))
        foreach($row in @($rows|Where-Object {$_.ParentProcessId -eq $parent})){
          $script:operationProcessId=[int]$row.ProcessId
          if($null -ne $row.CreationDate -and ([DateTimeOffset]$row.CreationDate).UtcDateTime -lt $parentCreated){continue}
          if($identities.ContainsKey([string]$row.ProcessId)){throw 'PROCESS_TREE_CYCLE'}
          $child=[UpgradeProcessNative]::OpenObservedProcess($row.ProcessId)
          if($null -eq $child){throw 'PROCESS_TREE_CHANGED'}
          $held+=,$child;$identity=Identity $child
          if($identity.parentProcessId -ne $parent -or [DateTimeOffset]::Parse($identity.createdAt) -lt [DateTimeOffset]::Parse($identities[[string]$parent].createdAt)){throw 'PROCESS_TREE_CHANGED'}
          $identities[[string]$identity.pid]=$identity;$pending.Enqueue($identity.pid)
          if($identities.Count -gt 128){throw 'PROCESS_TREE_TOO_LARGE'}
        }
      }
      return [pscustomobject]@{root=$root;knownDescendants=@($identities.Values|Where-Object {$_.pid -ne $root.pid}|Sort-Object pid)}
    } finally { foreach($item in $held){$item.Dispose()};$rootProcess.Dispose() }
  }
  if($inputValue.operation -eq 'stop'){
    $held=@();$proof=@();$requested=@($inputValue.root)+@($inputValue.knownDescendants)
    try {
      foreach($expected in $requested){
        $script:operationStage='stop-validate';$script:operationProcessId=$expected.pid
        $process=ProcessOrAbsent $expected.pid
        if($null -eq $process){$proof+=,[pscustomobject]@{identity=$expected;observation='pid-absent'};continue}
        $held+=,[pscustomobject]@{process=$process;expected=$expected;requestError=0}
        $actual=Identity $process
        if(-not (SameIdentity $actual $expected)){throw 'PROCESS_IDENTITY_CHANGED'}
      }
      # Validate and hold every native identity before mutating anything. A child
      # guardian must actually exit before it can observe its parent's exit.
      $descendants=@($held|Where-Object {$_.expected.pid -ne $inputValue.root.pid})
      $roots=@($held|Where-Object {$_.expected.pid -eq $inputValue.root.pid})
      $deadline=[DateTime]::UtcNow.AddMilliseconds($inputValue.timeoutMs)
      foreach($item in $descendants){
        $script:operationStage='stop-descendant-request';$script:operationProcessId=$item.expected.pid
        if(-not [UpgradeProcessNative]::Wait($item.process.Handle,0)){$item.requestError=[UpgradeProcessNative]::RequestStop($item.process.Handle)}
      }
      foreach($item in $descendants){
        $script:operationStage='stop-descendant-wait';$script:operationProcessId=$item.expected.pid
        $remaining=[Math]::Max(0,[int]($deadline-[DateTime]::UtcNow).TotalMilliseconds)
        [UpgradeProcessNative]::ConfirmStop($item.process.Handle,$remaining,$item.requestError)
        $proof+=,[pscustomobject]@{identity=$item.expected;observation='owned-handle-signaled';exitCode=$item.process.ExitCode;terminationErrorCode=$item.requestError}
      }
      foreach($item in $roots){
        $script:operationStage='stop-root-request';$script:operationProcessId=$item.expected.pid
        if(-not [UpgradeProcessNative]::Wait($item.process.Handle,0)){$item.requestError=[UpgradeProcessNative]::RequestStop($item.process.Handle)}
      }
      foreach($item in $roots){
        $script:operationStage='stop-root-wait';$script:operationProcessId=$item.expected.pid
        $remaining=[Math]::Max(0,[int]($deadline-[DateTime]::UtcNow).TotalMilliseconds)
        [UpgradeProcessNative]::ConfirmStop($item.process.Handle,$remaining,$item.requestError)
        $proof+=,[pscustomobject]@{identity=$item.expected;observation='owned-handle-signaled';exitCode=$item.process.ExitCode;terminationErrorCode=$item.requestError}
      }
      return [pscustomobject]@{schemaVersion='scr.owned-process-stop/v1';scope='explicit-identities';stopOrder='descendants-before-root';allRequestedExited=$true;processes=@($proof)}
    } finally { foreach($item in $held){$item.process.Dispose()} }
  }
  if($inputValue.operation -eq 'launch'){
    $directoryPins=$null;$receiptPins=$null;$profilePins=$null;$executableFile=$null;$launch=$null;$process=$null
    try {
      $directoryPins=[UpgradeProcessNative+DirectoryPins]::new([IO.Path]::GetDirectoryName($inputValue.executable))
      $receiptPins=[UpgradeProcessNative+DirectoryPins]::new($inputValue.receiptDirectory)
      $profilePins=[UpgradeProcessNative+DirectoryPins]::new($inputValue.userDataPath)
      if(([IO.File]::GetAttributes($inputValue.executable) -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'UNSAFE_PROCESS_PATH'}
      $executableFile=[UpgradeProcessNative]::PinnedFile($inputValue.executable)
      if([UpgradeProcessNative]::Digest($executableFile) -ne $inputValue.sha256){throw 'PROCESS_IMAGE_PIN_MISMATCH'}
      $launch=[UpgradeProcessNative+PreparedLaunch]::new($inputValue.executable,[IO.Path]::GetDirectoryName($inputValue.executable),$inputValue.userDataPath)
      $process=[Diagnostics.Process]::GetProcessById($launch.ProcessId)
      $identity=Identity $process
      $receipt=[pscustomobject]@{schemaVersion='scr.owned-image-launch/v1';transactionId=$inputValue.transactionId;role=$inputValue.role;sha256=$inputValue.sha256;userDataPath=$inputValue.userDataPath;process=$identity;primaryThreadId=$launch.ThreadId;mechanism='win32-breakaway-suspended-durable-receipt';createdAt=[DateTime]::UtcNow.ToString('o')}
      DurableNew $inputValue.receiptPath $receipt
      $launch.ResumeAfterReceipt()
      return $receipt
    } finally {
      if($null -ne $process){$process.Dispose()}
      if($null -ne $launch){$launch.Dispose()}
      if($null -ne $executableFile){$executableFile.Dispose()}
      if($null -ne $profilePins){$profilePins.Dispose()}
      if($null -ne $receiptPins){$receiptPins.Dispose()}
      if($null -ne $directoryPins){$directoryPins.Dispose()}
    }
  }
  throw 'INVALID_PROCESS_OPERATION'
}
`;

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const HASH = /^[a-f0-9]{64}$/u;
function identity(value) {
  requireImage(value && Number.isSafeInteger(value.pid) && value.pid > 4 &&
    Number.isSafeInteger(value.parentProcessId) && value.parentProcessId >= 0 &&
    Number.isSafeInteger(value.sessionId) && value.sessionId >= 0 &&
    typeof value.createdAt === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/u.test(value.createdAt) &&
    Number.isFinite(Date.parse(value.createdAt)) && typeof value.executable === "string" &&
    isAbsolute(value.executable) && !/[\0\r\n"]/u.test(value.executable) &&
    !value.executable.startsWith("\\\\") && !value.executable.startsWith("//"), "INVALID_PROCESS_IDENTITY");
  return { pid: value.pid, createdAt: value.createdAt, sessionId: value.sessionId,
    executable: resolve(value.executable), parentProcessId: value.parentProcessId };
}
function sameIdentity(a, b) {
  return a !== null && a.pid === b.pid && a.createdAt === b.createdAt && a.sessionId === b.sessionId &&
    a.parentProcessId === b.parentProcessId && a.executable.toLowerCase() === b.executable.toLowerCase();
}
function windowsOperation(input, timeoutMs = 45_000) {
  requireImage(process.platform === "win32", "WINDOWS_REQUIRED");
  const script = "$inputValue=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" +
    Buffer.from(JSON.stringify(input), "utf8").toString("base64") + "'))|ConvertFrom-Json\n" +
    "Add-Type -TypeDefinition @'\n" + NATIVE_SOURCE + "\n'@\n" + POWERSHELL +
    "\ntry { $value=Execute; [Console]::Out.WriteLine((@{ok=$true;value=$value}|ConvertTo-Json -Depth 16 -Compress)) }" +
    " catch { $cause=$_.Exception; while($null -ne $cause.InnerException){$cause=$cause.InnerException}; $message=$cause.Message; if($message -notmatch '^[A-Z][A-Z0-9_]{1,79}$'){$message='WINDOWS_PROCESS_OPERATION_FAILED'};" +
    "[Console]::Out.WriteLine((@{ok=$false;code=$message;nativeErrorCode=$cause.NativeErrorCode;stage=$script:operationStage;processId=$script:operationProcessId}|ConvertTo-Json -Compress)); exit 1 }";
  const result = spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from("[Console]::InputEncoding=[Text.UTF8Encoding]::new($false);[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$source=[Console]::In.ReadToEnd();Invoke-Expression $source", "utf16le").toString("base64")],
    { env: windowsPowerShellEnvironment(), input: script, encoding: "utf8", windowsHide: true, shell: false, timeout: timeoutMs, maxBuffer: 131072 });
  let output;
  try { output = JSON.parse(result.stdout); } catch { requireImage(false, result.error ? "WINDOWS_PROCESS_ADAPTER_UNAVAILABLE" : "WINDOWS_PROCESS_INVALID_RECEIPT"); }
  if (!output.ok || result.status !== 0 || result.error) {
    throw Object.assign(new Error(output.code ?? "WINDOWS_PROCESS_OPERATION_FAILED"), { code: output.code ?? "WINDOWS_PROCESS_OPERATION_FAILED",
      nativeErrorCode: output.nativeErrorCode ?? null, operation: input.operation, stage: output.stage ?? null, processId: output.processId ?? null });
  }
  return output.value;
}
export async function captureProcessIdentity(pid) {
  requireImage(Number.isSafeInteger(pid) && pid > 4, "INVALID_PROCESS_IDENTITY");
  const value = windowsOperation({ operation: "capture", pid });
  return value === null ? null : identity(value);
}
/** Read-only exit proof for pinned births; PID reuse never authorizes stopping its new owner. */
export async function observeProcessExit(identities) {
  requireImage(Array.isArray(identities) && identities.length > 0 && identities.length <= 128, "INVALID_PROCESS_IDENTITY");
  const expected = identities.map(identity);
  const value = windowsOperation({ operation: "exited", identities: expected });
  requireImage(Array.isArray(value) && value.length === expected.length && value.every(item => typeof item === "boolean"), "WINDOWS_PROCESS_INVALID_RECEIPT");
  return value;
}
/** A fresh read-only tree. Callers still own the authorization for its exact root. */
export async function captureProcessTree(rootInput) {
  const root = identity(rootInput);
  const value = windowsOperation({ operation: "tree", root });
  return { root: identity(value.root), knownDescendants: (value.knownDescendants ?? []).map(identity) };
}
/**
 * Stops only the supplied identities, never a name/path match or a newly found PID.
 * An empty descendants array deliberately stops only the root (e.g. a watchdog).
 * Every descendant handle must signal exit before the root is terminated.
 * The receipt proves closure of this explicit set, not arbitrary future descendants.
 */
export async function stopExactProcessTree({ root: rootInput, knownDescendants = [], timeoutMs = 15_000 }) {
  const root = identity(rootInput), descendants = knownDescendants.map(identity);
  requireImage(descendants.length <= 127 && Number.isSafeInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 120_000, "INVALID_PROCESS_STOP");
  const family = new Map([root, ...descendants].map(value => [value.pid, value]));
  requireImage(family.size === descendants.length + 1 && !family.has(process.pid), "INVALID_PROCESS_STOP");
  for (const child of descendants) {
    const seen = new Set([child.pid]); let current = child;
    while (current.pid !== root.pid) {
      const parent = family.get(current.parentProcessId);
      requireImage(parent && !seen.has(parent.pid) && current.sessionId === root.sessionId &&
        Date.parse(current.createdAt) >= Date.parse(parent.createdAt), "INVALID_PROCESS_TREE");
      seen.add(parent.pid); current = parent;
    }
  }
  return windowsOperation({ operation: "stop", root, knownDescendants: descendants, timeoutMs }, timeoutMs + 30_000);
}
function launchScope(input) {
  requireImage(input && UUID.test(input.transactionId) && ["original", "candidate", "rollback"].includes(input.role) && HASH.test(input.sha256) &&
    typeof input.executable === "string" && isAbsolute(input.executable) && !/[\0\r\n"]/u.test(input.executable) &&
    !input.executable.startsWith("\\\\") && !input.executable.startsWith("//") &&
    typeof input.receiptDirectory === "string" && isAbsolute(input.receiptDirectory) &&
    typeof input.userDataPath === "string" && isAbsolute(input.userDataPath) && !/[\0\r\n"]/u.test(input.userDataPath) &&
    !input.userDataPath.startsWith("\\\\") && !input.userDataPath.startsWith("//"), "INVALID_PROCESS_LAUNCH");
  return { executable: resolve(input.executable), sha256: input.sha256, transactionId: input.transactionId, role: input.role,
    userDataPath: resolve(input.userDataPath), receiptDirectory: resolve(input.receiptDirectory), receiptPath: join(resolve(input.receiptDirectory), input.role + ".launch.json") };
}
export async function readOwnedLaunch(input) {
  const scope = launchScope(input); await plainImageDirectory(scope.receiptDirectory);
  const before = await lstat(scope.receiptPath).catch(error => { if (error.code === "ENOENT") return null; throw error; });
  if (before === null) return null;
  requireImage(before.isFile() && !before.isSymbolicLink() && before.nlink === 1 && before.size > 0 && before.size <= 16384 &&
    resolve(await realpath(scope.receiptPath)).toLowerCase() === scope.receiptPath.toLowerCase(), "UNSAFE_LAUNCH_RECEIPT");
  const file = await open(scope.receiptPath, "r");
  try {
    const opened = await file.stat();
    requireImage(opened.ino === before.ino && opened.dev === before.dev && opened.size === before.size, "LAUNCH_RECEIPT_CHANGED");
    const bytes = await file.readFile(), after = await file.stat();
    requireImage(after.nlink === 1 && after.size === opened.size && after.mtimeMs === opened.mtimeMs && after.ctimeMs === opened.ctimeMs, "LAUNCH_RECEIPT_CHANGED");
    let receipt; try { receipt = JSON.parse(bytes.toString("utf8")); } catch { requireImage(false, "INVALID_LAUNCH_RECEIPT"); }
    requireImage(receipt.schemaVersion === "scr.owned-image-launch/v1" && receipt.transactionId === scope.transactionId && receipt.role === scope.role &&
      receipt.sha256 === scope.sha256 && typeof receipt.userDataPath === "string" &&
      resolve(receipt.userDataPath).toLowerCase() === scope.userDataPath.toLowerCase() &&
      identity(receipt.process).executable.toLowerCase() === scope.executable.toLowerCase(), "LAUNCH_RECEIPT_SCOPE_MISMATCH");
    return { ...receipt, process: identity(receipt.process), receiptPath: scope.receiptPath };
  } finally { await file.close(); }
}
/** Fixed executable and pinned user profile; no caller-supplied arguments or arbitrary environment. */
export async function launchPinnedImage(input) {
  const scope = launchScope(input); await plainImageDirectory(scope.receiptDirectory); await plainImageDirectory(scope.userDataPath);
  requireImage((await imageFile(scope.executable))?.sha256 === scope.sha256, "PROCESS_IMAGE_PIN_MISMATCH");
  const existing = await readOwnedLaunch(scope);
  if (existing !== null) {
    const running = await captureProcessIdentity(existing.process.pid);
    requireImage(running !== null, "OWNED_LAUNCH_EXITED");
    requireImage(sameIdentity(running, existing.process), "PROCESS_IDENTITY_CHANGED");
    return { ...existing.process, transactionId: scope.transactionId, role: scope.role, receiptPath: existing.receiptPath, repeated: true };
  }
  const receipt = windowsOperation({ operation: "launch", ...scope });
  return { ...identity(receipt.process), transactionId: scope.transactionId, role: scope.role, receiptPath: scope.receiptPath, repeated: false };
}
