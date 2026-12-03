using System;
using System.Diagnostics;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.IO;
using System.Text;
using System.Xml;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Threading;
using Microsoft.Win32.SafeHandles;

// Compile as WindowsApplication: neither this launcher nor its console child
// allocates a console. Waiting and forwarding the exit code preserve task state.
public static class MaintenanceTaskLauncher
{
    private static readonly object LogLock = new object();
    private static string logPath;
    private const long MaxLogBytes = 2 * 1024 * 1024;

    private static void Log(string kind, string text)
    {
        if (text == null || String.IsNullOrEmpty(logPath)) return;
        lock (LogLock)
        {
            try
            {
                string folder = Path.GetDirectoryName(logPath);
                if (!String.IsNullOrEmpty(folder)) Directory.CreateDirectory(folder);
                if (File.Exists(logPath) && new FileInfo(logPath).Length >= MaxLogBytes)
                {
                    if (File.Exists(logPath + ".1")) File.Delete(logPath + ".1");
                    File.Move(logPath, logPath + ".1");
                }
                File.AppendAllText(logPath, DateTimeOffset.Now.ToString("o") + " [" + kind + "] " + text + Environment.NewLine, new UTF8Encoding(false));
            }
            catch { /* Logging failures must not interrupt the supervised task. */ }
        }
    }

    private static string Field(XmlDocument config, string name, bool required)
    {
        XmlNode node = config.SelectSingleNode("/NoConsoleTask/" + name);
        string value = node == null ? "" : node.InnerText;
        if (required && String.IsNullOrWhiteSpace(value))
            throw new InvalidDataException("Missing configuration field: " + name);
        return value;
    }

    private static string Digest(Stream stream)
    {
        using (SHA256 sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
    }

    private static XmlDocument VerifiedConfiguration(string path, string expected)
    {
        if (expected.Length != 64 || expected != expected.ToLowerInvariant()) throw new InvalidDataException("Invalid configuration digest.");
        foreach (char c in expected) if (!Uri.IsHexDigit(c)) throw new InvalidDataException("Invalid configuration digest.");
        byte[] bytes;
        using (FileStream file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
        {
            if (file.Length < 1 || file.Length > 262144) throw new InvalidDataException("Configuration size is invalid.");
            if (Digest(file) != expected) throw new InvalidDataException("Configuration digest changed.");
            file.Position = 0; bytes = new byte[(int)file.Length];
            int offset = 0;
            while (offset < bytes.Length) { int n = file.Read(bytes, offset, bytes.Length - offset); if (n == 0) throw new EndOfStreamException(); offset += n; }
        }
        XmlDocument config = new XmlDocument(); config.XmlResolver = null;
        XmlReaderSettings settings = new XmlReaderSettings(); settings.DtdProcessing = DtdProcessing.Prohibit;
        settings.XmlResolver = null; settings.MaxCharactersInDocument = 262144;
        using (MemoryStream source = new MemoryStream(bytes, false))
        using (XmlReader reader = XmlReader.Create(source, settings)) config.Load(reader);
        return config;
    }

    private static List<FileStream> PinInputs(XmlDocument config, string executable)
    {
        List<FileStream> handles = new List<FileStream>(); bool executablePinned = false;
        try
        {
            XmlNodeList entries = config.SelectNodes("/NoConsoleTask/PinnedFiles/File");
            if (entries == null || entries.Count < 3 || entries.Count > 5) throw new InvalidDataException("Fixed input pins are required.");
            foreach (XmlNode entry in entries)
            {
                string path = entry.Attributes["path"].Value, expected = entry.Attributes["sha256"].Value;
                if (!Path.IsPathRooted(path) || path.StartsWith("\\\\") || expected.Length != 64) throw new InvalidDataException("Invalid fixed input.");
                FileStream file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
                handles.Add(file);
                if (Digest(file) != expected) throw new InvalidDataException("A fixed input changed.");
                if (String.Equals(Path.GetFullPath(path), Path.GetFullPath(executable), StringComparison.OrdinalIgnoreCase)) executablePinned = true;
            }
            if (!executablePinned) throw new InvalidDataException("The executable is not pinned.");
            return handles;
        }
        catch { foreach (FileStream file in handles) file.Dispose(); throw; }
    }


    // Creation-time assignment closes the gap between Process.Start and a later
    // AssignProcessToJobObject. Only the launcher owns the non-inheritable Job handle.
    private const uint KillOnJobClose = 0x00002000, ExplicitBreakaway = 0x00000800;
    private const uint ExtendedStartupInfo = 0x00080000, CreateSuspended = 0x00000004, CreateNoWindow = 0x08000000;
    private const uint Infinite = 0xffffffff, WaitTimeout = 258;
    [StructLayout(LayoutKind.Sequential)] private struct Security {
        public int length; public IntPtr descriptor; [MarshalAs(UnmanagedType.Bool)] public bool inherit;
    }
    [StructLayout(LayoutKind.Sequential)] private struct Startup {
        public int cb; public IntPtr reserved, desktop, title; public int x,y,xSize,ySize,xChars,yChars,fill,flags;
        public short show, reservedBytes; public IntPtr reservedData, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)] private struct StartupEx { public Startup startup; public IntPtr attributes; }
    [StructLayout(LayoutKind.Sequential)] private struct ProcessInfo { public IntPtr process, thread; public int pid, tid; }
    [StructLayout(LayoutKind.Sequential)] private struct BasicLimit {
        public long processTime,jobTime; public uint flags; public UIntPtr minWorking,maxWorking;
        public uint activeLimit; public UIntPtr affinity; public uint priority,scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] private struct Io { public ulong readOps,writeOps,otherOps,readBytes,writeBytes,otherBytes; }
    [StructLayout(LayoutKind.Sequential)] private struct ExtendedLimit { public BasicLimit basic; public Io io; public UIntPtr processMemory,jobMemory,peakProcess,peakJob; }
    [StructLayout(LayoutKind.Sequential)] private struct Accounting {
        public long totalUser,totalKernel,periodUser,periodKernel;
        public uint pageFaults,totalProcesses,activeProcesses,terminatedProcesses;
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] private static extern IntPtr CreateJobObject(IntPtr security,string name);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool SetInformationJobObject(IntPtr job,int kind,ref ExtendedLimit info,uint size);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool QueryInformationJobObject(IntPtr job,int kind,out Accounting info,uint size,IntPtr returned);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool TerminateJobObject(IntPtr job,uint code);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr bytes);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previous,IntPtr returned);
    [DllImport("kernel32.dll")] private static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] private static extern bool CreateProcess(string executable,StringBuilder command,IntPtr processSecurity,IntPtr threadSecurity,bool inherit,uint flags,IntPtr environment,string directory,ref StartupEx startup,out ProcessInfo process);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern uint WaitForSingleObject(IntPtr handle,uint milliseconds);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool GetExitCodeProcess(IntPtr process,out uint code);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool CreatePipe(out IntPtr read,out IntPtr write,ref Security security,uint size);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool SetHandleInformation(IntPtr handle,uint mask,uint flags);

    private static void Close(ref IntPtr handle) {
        if(handle!=IntPtr.Zero) { CloseHandle(handle); handle=IntPtr.Zero; }
    }
    private static Thread ReadLog(ref IntPtr handle,string kind) {
        SafeFileHandle safe=new SafeFileHandle(handle,true); handle=IntPtr.Zero;
        FileStream stream;
        try { stream=new FileStream(safe,FileAccess.Read); }
        catch { safe.Dispose(); throw; }
        Thread reader=new Thread(delegate() {
            try {
                using(stream)
                using(StreamReader lines=new StreamReader(stream,new UTF8Encoding(false),true)) {
                    string line; while((line=lines.ReadLine())!=null) Log(kind,line);
                }
            } catch(Exception error) { Log("error","Output read failed: "+error.Message); }
        });
        reader.IsBackground=true;
        try { reader.Start(); return reader; }
        catch { stream.Dispose(); throw; }
    }
    private static void StopOwnedJob(IntPtr job,IntPtr process) {
        if(!TerminateJobObject(job,1)) throw new Win32Exception();
        // A held process handle cannot change meaning if the numeric PID is reused.
        if(process!=IntPtr.Zero && WaitForSingleObject(process,5000)!=0)
            throw new InvalidOperationException("Owned child did not exit.");
        Stopwatch elapsed=Stopwatch.StartNew();
        for(;;) {
            Accounting info;
            if(!QueryInformationJobObject(job,1,out info,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero))
                throw new Win32Exception();
            if(info.activeProcesses==0) return;
            if(elapsed.ElapsedMilliseconds>=5000) throw new InvalidOperationException("Owned process tree did not exit.");
            Thread.Sleep(20);
        }
    }
    private static int RunOwnedChild(string executable,string arguments,string directory) {
        IntPtr job=IntPtr.Zero,list=IntPtr.Zero,jobs=IntPtr.Zero,handles=IntPtr.Zero;
        IntPtr inputRead=IntPtr.Zero,inputWrite=IntPtr.Zero,outputRead=IntPtr.Zero,outputWrite=IntPtr.Zero,errorRead=IntPtr.Zero,errorWrite=IntPtr.Zero;
        bool initialized=false; ProcessInfo child=new ProcessInfo();
        Thread output=null,error=null;
        try {
            job=CreateJobObject(IntPtr.Zero,null); if(job==IntPtr.Zero) throw new Win32Exception();
            ExtendedLimit limits=new ExtendedLimit();
            // The fixed upgrade worker may explicitly launch the main shell outside its
            // lifetime. Ordinary host/connector descendants remain in this kill Job.
            limits.basic.flags=KillOnJobClose|ExplicitBreakaway;
            if(!SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(ExtendedLimit)))) throw new Win32Exception();
            Security security=new Security(); security.length=Marshal.SizeOf(typeof(Security)); security.inherit=true;
            if(!CreatePipe(out inputRead,out inputWrite,ref security,0) ||
               !CreatePipe(out outputRead,out outputWrite,ref security,0) ||
               !CreatePipe(out errorRead,out errorWrite,ref security,0)) throw new Win32Exception();
            if(!SetHandleInformation(inputWrite,1,0) || !SetHandleInformation(outputRead,1,0) ||
               !SetHandleInformation(errorRead,1,0)) throw new Win32Exception();
            IntPtr bytes=IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref bytes);
            if(bytes==IntPtr.Zero) throw new Win32Exception();
            list=Marshal.AllocHGlobal(bytes);
            if(!InitializeProcThreadAttributeList(list,2,0,ref bytes)) throw new Win32Exception();
            initialized=true;
            jobs=Marshal.AllocHGlobal(IntPtr.Size); Marshal.WriteIntPtr(jobs,job);
            if(!UpdateProcThreadAttribute(list,0,new IntPtr(0x0002000d),jobs,new IntPtr(IntPtr.Size),IntPtr.Zero,IntPtr.Zero)) throw new Win32Exception();
            handles=Marshal.AllocHGlobal(3*IntPtr.Size);
            Marshal.WriteIntPtr(handles,0,inputRead); Marshal.WriteIntPtr(handles,IntPtr.Size,outputWrite); Marshal.WriteIntPtr(handles,2*IntPtr.Size,errorWrite);
            if(!UpdateProcThreadAttribute(list,0,new IntPtr(0x00020002),handles,new IntPtr(3*IntPtr.Size),IntPtr.Zero,IntPtr.Zero)) throw new Win32Exception();
            StartupEx startup=new StartupEx(); startup.startup.cb=Marshal.SizeOf(typeof(StartupEx)); startup.attributes=list;
            startup.startup.flags=0x101; startup.startup.show=0;
            startup.startup.input=inputRead; startup.startup.output=outputWrite; startup.startup.error=errorWrite;
            StringBuilder command=new StringBuilder("\""+executable+"\""+(arguments.Length==0?"":" "+arguments));
            if(!CreateProcess(executable,command,IntPtr.Zero,IntPtr.Zero,true,ExtendedStartupInfo|CreateSuspended|CreateNoWindow,
                IntPtr.Zero,directory.Length==0?null:directory,ref startup,out child)) throw new Win32Exception();
            // No unassigned running interval exists, and the Job itself is never inherited.
            Close(ref inputRead); Close(ref inputWrite); Close(ref outputWrite); Close(ref errorWrite);
            output=ReadLog(ref outputRead,"stdout"); error=ReadLog(ref errorRead,"stderr");
            uint previous=ResumeThread(child.thread);
            if(previous==Infinite) throw new Win32Exception();
            if(previous!=1) throw new InvalidOperationException("Unexpected primary thread state.");
            Close(ref child.thread);
            Log("start","childPid="+child.pid+" executable="+executable+" ownership=creation-time-job");
            if(WaitForSingleObject(child.process,Infinite)!=0) throw new Win32Exception();
            uint code; if(!GetExitCodeProcess(child.process,out code)) throw new Win32Exception();
            Log("exit","childPid="+child.pid+" exitCode="+code);
            return unchecked((int)code);
        }
        finally {
            try {
                // Normal completion also closes ordinary descendants. A forced launcher
                // exit invokes the same ownership boundary through KILL_ON_JOB_CLOSE.
                if(job!=IntPtr.Zero) StopOwnedJob(job,child.process);
            }
            finally {
                Close(ref child.thread); Close(ref child.process); Close(ref job);
                Close(ref inputRead); Close(ref inputWrite); Close(ref outputRead); Close(ref outputWrite); Close(ref errorRead); Close(ref errorWrite);
                if(initialized) DeleteProcThreadAttributeList(list);
                if(list!=IntPtr.Zero) Marshal.FreeHGlobal(list);
                if(jobs!=IntPtr.Zero) Marshal.FreeHGlobal(jobs);
                if(handles!=IntPtr.Zero) Marshal.FreeHGlobal(handles);
                if(output!=null) output.Join(5000);
                if(error!=null) error.Join(5000);
            }
        }
    }

    [STAThread]
    public static int Main(string[] args)
    {
        logPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "launcher-error.log");
        try
        {
            if (args.Length != 2 || !Path.IsPathRooted(args[0]))
                throw new ArgumentException("Expected the fixed XML configuration and its complete SHA-256.");
            XmlDocument config = VerifiedConfiguration(args[0], args[1]);
            string executable = Field(config, "Executable", true);
            string arguments = Field(config, "Arguments", false);
            string directory = Field(config, "WorkingDirectory", false);
            string configuredLog = Field(config, "LogPath", true);
            if (!Path.IsPathRooted(configuredLog)) throw new InvalidDataException("LogPath must be absolute.");
            logPath = configuredLog;
            if (!Path.IsPathRooted(executable) || !File.Exists(executable))
                throw new FileNotFoundException("Configured executable is missing.", executable);
            if (directory.Length > 0 && (!Path.IsPathRooted(directory) || !Directory.Exists(directory)))
                throw new DirectoryNotFoundException("Configured working directory is missing.");
            List<FileStream> pinnedInputs = PinInputs(config, executable);
            try
            {
                return RunOwnedChild(executable,arguments,directory);
            }
            finally { foreach (FileStream file in pinnedInputs) file.Dispose(); }
        }
        catch (Exception error)
        {
            Log("error", error.GetType().Name + ": " + error.Message);
            return 1;
        }
    }
}
