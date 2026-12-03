import { spawn } from "node:child_process";
import { join, win32 } from "node:path";

export interface WindowsPngTarget {
  readonly path: string;
  readonly parents: readonly string[];
}
const SCRIPT = String.raw`$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class NativePngSave {
 [StructLayout(LayoutKind.Sequential)] struct FileTime { public uint Low,High; }
 [StructLayout(LayoutKind.Sequential)] struct Info {
  public uint Attributes; public FileTime Created,Accessed,Written;
  public uint Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow;
 }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 static extern SafeFileHandle CreateFile(string name,uint access,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)]
 static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Info info);
 public sealed class Snapshot { public string path; public string[] parents; }
 sealed class Pins : IDisposable {
  public readonly List<SafeFileHandle> handles=new List<SafeFileHandle>();
  public readonly List<string> identities=new List<string>();
  public string path;
  public void Dispose(){ for(int i=handles.Count-1;i>=0;i--) handles[i].Dispose(); }
 }
 static string Identity(Info info) { return info.Volume.ToString("x8")+":"+info.IndexHigh.ToString("x8")+info.IndexLow.ToString("x8"); }
 static Info DirectoryInfo(SafeFileHandle handle) {
  Info info;
  if(!GetFileInformationByHandle(handle,out info)||(info.Attributes&0x10)==0)throw new InvalidOperationException("PARENT_UNAVAILABLE");
  if((info.Attributes&0x400)!=0)throw new InvalidOperationException("PARENT_REPARSE");
  if(info.IndexHigh==0&&info.IndexLow==0)throw new InvalidOperationException("PARENT_UNAVAILABLE");
  return info;
 }
 static void ValidatePath(string path) {
  if(String.IsNullOrEmpty(path)||path.Length<4||path.Length>4096||
    !((path[0]>='a'&&path[0]<='z')||(path[0]>='A'&&path[0]<='Z'))||
    path[1]!=':'||path[2]!='\\'||path.IndexOf(':',2)>=0)throw new InvalidOperationException("INVALID_PATH");
  foreach(char ch in path)if(ch<32)throw new InvalidOperationException("INVALID_PATH");
  foreach(string part in path.Substring(3).Split('\\')) {
   if(part=="."||part==".."||part.EndsWith(" ")||part.EndsWith(".")||
     part.IndexOfAny(new char[]{'<','>','"','|','?','*','/'})>=0||
     System.Text.RegularExpressions.Regex.IsMatch(part,@"^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)",
       System.Text.RegularExpressions.RegexOptions.IgnoreCase|System.Text.RegularExpressions.RegexOptions.CultureInvariant))
      throw new InvalidOperationException("INVALID_PATH");
  }
  if(!String.Equals(Path.GetFullPath(path),path,StringComparison.OrdinalIgnoreCase)||
    !String.Equals(Path.GetExtension(path),".png",StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException("INVALID_PATH");
 }
 static Pins Acquire(string path) {
  ValidatePath(path);
  var pin=new Pins();pin.path=path;
  try {
   var paths=new List<string>();string parent=Path.GetDirectoryName(path);
   while(!String.IsNullOrEmpty(parent)) {
    if(paths.Count>=64)throw new InvalidOperationException("INVALID_PATH");
    paths.Add(parent); string next=Path.GetDirectoryName(parent);
    if(String.Equals(parent,next,StringComparison.OrdinalIgnoreCase))break;
    parent=next;
   }
   if(paths.Count==0)throw new InvalidOperationException("INVALID_PATH");
   paths.Reverse();
   foreach(var directory in paths) {
    // Only share READ: neither rename/delete nor in-place reparse writes may race the create.
    var handle=CreateFile(directory,0x81,1,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
    if(handle.IsInvalid){handle.Dispose();throw new InvalidOperationException("PARENT_UNAVAILABLE");}
    pin.handles.Add(handle);
    pin.identities.Add(Identity(DirectoryInfo(handle)));
   }
   return pin;
  }catch{pin.Dispose();throw;}
 }
 public static Snapshot Inspect(string path) {
  using(var pin=Acquire(path)){return new Snapshot{path=pin.path,parents=pin.identities.ToArray()};}
 }
 public static void Save(string path,string[] expected,byte[] png) {
  if(png==null||png.Length<8||png.Length>6*1024*1024)throw new InvalidOperationException("INVALID_IMAGE");
  byte[] signature={137,80,78,71,13,10,26,10};
  for(int i=0;i<signature.Length;i++)if(png[i]!=signature[i])throw new InvalidOperationException("INVALID_IMAGE");
  using(var pin=Acquire(path)) {
   if(expected==null||expected.Length!=pin.identities.Count)throw new InvalidOperationException("PARENT_CHANGED");
   for(int i=0;i<expected.Length;i++)if(expected[i]!=pin.identities[i]||expected[i]!=Identity(DirectoryInfo(pin.handles[i])))throw new InvalidOperationException("PARENT_CHANGED");
   var file=CreateFile(pin.path,0x40000000,0,IntPtr.Zero,1,0x00200080,IntPtr.Zero);
   if(file.IsInvalid) {
    int error=Marshal.GetLastWin32Error();file.Dispose();
    throw new InvalidOperationException(error==80||error==183?"EXISTS":"SAVE_FAILED");
   }
   using(file)using(var stream=new FileStream(file,FileAccess.Write)){stream.Write(png,0,png.Length);stream.Flush(true);}
  }
 }
}
'@
try {
 $inputStream=[Console]::OpenStandardInput();$header=[IO.MemoryStream]::new()
 while(($byte=$inputStream.ReadByte())-ne10){if($byte-lt0 -or $header.Length-ge1048576){throw 'INPUT_INVALID'};$header.WriteByte([byte]$byte)}
 $request=[Text.UTF8Encoding]::new($false,$true).GetString($header.ToArray())|ConvertFrom-Json
 if($request.operation-eq'inspect'){$result=[NativePngSave]::Inspect([string]$request.path)}
 elseif($request.operation-eq'save'){
  $length=[int]$request.length;if($length-lt8 -or $length-gt6291456){throw 'INPUT_INVALID'}
  $bytes=[byte[]]::new($length);$offset=0
  while($offset-lt$length){$read=$inputStream.Read($bytes,$offset,$length-$offset);if($read-le0){throw 'INPUT_INVALID'};$offset+=$read}
  if($inputStream.ReadByte()-ne-1){throw 'INPUT_INVALID'}
  [NativePngSave]::Save([string]$request.path,[string[]]$request.parents,$bytes);$result=@{saved=$true}
 }else{throw 'INPUT_INVALID'}
 [pscustomobject]@{ok=$true;result=$result}|ConvertTo-Json -Depth 5 -Compress
}catch{
 $code=$_.Exception.GetBaseException().Message
 if($code-notin@('INVALID_PATH','PARENT_UNAVAILABLE','PARENT_REPARSE','PARENT_CHANGED','INVALID_IMAGE','EXISTS','SAVE_FAILED')){$code='SAVE_FAILED'}
 [pscustomobject]@{ok=$false;code=$code}|ConvertTo-Json -Compress
}`;
const MESSAGES: Readonly<Record<string, string>> = {
  INVALID_PATH: "请选择普通本地磁盘上的完整新 PNG 路径；不支持网络、设备或备用数据流路径。",
  PARENT_UNAVAILABLE: "保存目录不可用或无法锁定，请重新选择普通文件夹。",
  PARENT_REPARSE: "保存路径包含链接或重解析目录，未写入图片；请选择普通文件夹。",
  PARENT_CHANGED: "保存目录在确认后发生变化，未写入图片；请重新选择。",
  INVALID_IMAGE: "PNG 图片无效或超过 6 MiB。",
  EXISTS: "该文件已存在，图片没有保存；请选择新文件名。",
  SAVE_FAILED: "图片未能安全保存，请检查所选目录和磁盘空间；文件未附加。",
};
async function operation(input: Record<string, unknown>, png?: Uint8Array): Promise<unknown> {
  if (process.platform !== "win32") throw new Error("本版本安全截图保存仅在 Windows 可用。");
  const executable = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== "psmodulepath")),
    PSModulePath: join(executable, "..", "Modules") };
  const header = Buffer.from(JSON.stringify(input) + "\n", "utf8");
  if (header.length > 1_048_576) throw new Error(MESSAGES.INVALID_PATH);
  return await new Promise((resolve, reject) => {
    const child = spawn(executable, ["-NoProfile", "-NonInteractive", "-Command", SCRIPT],
      { env, windowsHide: true, shell: false, stdio: ["pipe", "pipe", "pipe"] });
    const output: Buffer[] = []; let bytes = 0, settled = false;
    const fail = () => { if (!settled) { settled = true; clearTimeout(timer); child.kill(); reject(new Error(MESSAGES.SAVE_FAILED)); } };
    const timer = setTimeout(fail, 15_000);
    child.stdout.on("data", (chunk: Buffer) => { bytes += chunk.length; if (bytes > 1_048_576) fail(); else output.push(chunk); });
    child.stderr.on("data", () => {}); // Never return raw path, input pixels or native exception output.
    child.stdin.on("error", fail); child.once("error", fail);
    child.once("close", code => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (code !== 0) { reject(new Error(MESSAGES.SAVE_FAILED)); return; }
      try {
        const result = JSON.parse(Buffer.concat(output).toString("utf8")) as { ok?: boolean; code?: string; result?: unknown };
        if (result.ok !== true) throw new Error(MESSAGES[result.code ?? ""] ?? MESSAGES.SAVE_FAILED);
        resolve(result.result);
      } catch (error) { reject(error instanceof SyntaxError ? new Error(MESSAGES.SAVE_FAILED) : error); }
    });
    child.stdin.end(png === undefined ? header : Buffer.concat([header, png]));
  });
}
export async function pinWindowsPngTarget(path: string): Promise<WindowsPngTarget> {
  const value = await operation({ operation: "inspect", path }) as Partial<WindowsPngTarget>;
  if (value.path !== path || !win32.isAbsolute(path) || !Array.isArray(value.parents) || value.parents.length < 1 ||
      value.parents.length > 64 || value.parents.some(id => typeof id !== "string" || !/^[0-9a-f]{8}:[0-9a-f]{16}$/u.test(id))) {
    throw new Error(MESSAGES.PARENT_UNAVAILABLE);
  }
  return value as WindowsPngTarget;
}
export async function writeWindowsPinnedPng(target: WindowsPngTarget, png: Uint8Array): Promise<void> {
  const result = await operation({ operation: "save", path: target.path, parents: target.parents, length: png.byteLength }, png) as { saved?: boolean };
  if (result.saved !== true) throw new Error(MESSAGES.SAVE_FAILED);
}
