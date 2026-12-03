import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { readOwnedTaskWindowInventory } from "./ui-acceptance-task-window-native.mjs";
import { nativeWindowProbeTypeDefinition } from "./ui-acceptance-webdriver.mjs";

const windowsOnly = { skip: process.platform !== "win32", timeout: 30_000 };

const fixtureDefinition = `
public static class AcceptanceInventoryFixture {
  private static readonly System.Collections.Generic.List<System.IntPtr> windows =
    new System.Collections.Generic.List<System.IntPtr>();
  private static readonly System.Collections.Generic.List<long> applications =
    new System.Collections.Generic.List<long>();
  public static long MainWindowId { get { return applications[0]; } }
  public static long[] ApplicationWindowIds { get { return applications.ToArray(); } }
  public static long HelperWindowId { get; private set; }
  [System.Runtime.InteropServices.DllImport("user32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
  private static extern System.IntPtr CreateWindowEx(uint extendedStyle,string className,string title,uint style,
    int x,int y,int width,int height,System.IntPtr parent,System.IntPtr menu,System.IntPtr instance,System.IntPtr parameter);
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  private static extern bool DestroyWindow(System.IntPtr window);
  private static long Create(string className,string title,int width,int height) {
    // WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW; visible popup, entirely off-screen.
    var window = CreateWindowEx(0x08000080,className,title,0x90000000,-32000,-32000,width,height,
      System.IntPtr.Zero,System.IntPtr.Zero,System.IntPtr.Zero,System.IntPtr.Zero);
    if (window == System.IntPtr.Zero) throw new System.InvalidOperationException("Inventory fixture window unavailable");
    windows.Add(window);
    return window.ToInt64();
  }
  public static void Open(bool invalidApplication) {
    applications.Add(Create("STATIC","Inventory main",320,240));
    applications.Add(Create("STATIC","Inventory Task A",360,280));
    applications.Add(Create("STATIC","任务 B — Sovereign",400,300));
    HelperWindowId = Create("EDIT","",0,0);
    if (invalidApplication) applications.Add(Create("STATIC","Invalid application window",0,0));
  }
  public static void Close() {
    bool failed = false;
    for (int index = windows.Count - 1; index >= 0; index--)
      if (!DestroyWindow(windows[index])) failed = true;
    windows.Clear();
    if (failed) throw new System.InvalidOperationException("Inventory fixture window cleanup failed");
  }
}
`;

async function closeFixture(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, "close");
  child.stdin.end();
  const deadline = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }, 5_000);
  deadline.unref();
  try { await closed; } finally { clearTimeout(deadline); }
}

async function nativeFixture(context, invalidApplication = false) {
  const executable = join(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows",
    "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = [
    "$ErrorActionPreference='Stop'",
    "Import-Module (Join-Path $PSHOME 'Modules\\CimCmdlets\\CimCmdlets.psd1')",
    "Add-Type -TypeDefinition @'",
    nativeWindowProbeTypeDefinition(),
    fixtureDefinition,
    "'@",
    "try {",
    " [AcceptanceInventoryFixture]::Open(" + (invalidApplication ? "$true" : "$false") + ")",
    " $fixtureProcess=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID) -Property ProcessId,CreationDate,ExecutablePath",
    " $helper=[IntPtr]::new([AcceptanceInventoryFixture]::HelperWindowId)",
    " $physical=[AcceptanceWindowProbe]::ReadPhysicalBounds($helper,[uint32]$PID)",
    " $record=[pscustomobject]@{processId=[int]$PID;startedAt=$fixtureProcess.CreationDate.ToUniversalTime().ToString('o');" +
      "executable=$fixtureProcess.ExecutablePath;mainWindowId=[AcceptanceInventoryFixture]::MainWindowId;" +
      "applicationWindowIds=@([AcceptanceInventoryFixture]::ApplicationWindowIds);" +
      "helperWindowId=[AcceptanceInventoryFixture]::HelperWindowId;helperVisible=[AcceptanceWindowProbe]::IsWindowVisible($helper);" +
      "helperWidth=$physical.ClientBounds.Right-$physical.ClientBounds.Left;helperHeight=$physical.ClientBounds.Bottom-$physical.ClientBounds.Top}",
    " [Console]::Out.WriteLine(($record|ConvertTo-Json -Depth 3 -Compress))",
    " [Console]::Out.Flush()",
    " [void][Console]::ReadLine()",
    "} finally { [AcceptanceInventoryFixture]::Close() }",
  ].join("\n");
  const child = spawn(executable, ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PSMODULEPATH")),
      PSModulePath: join(executable, "..", "Modules") },
  });
  child.stdin.on("error", () => {});
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", value => { stderr += value; });
  const lines = createInterface({ input: child.stdout });
  context.after(async () => {
    await closeFixture(child);
    lines.close();
    assert.equal(child.exitCode, 0, stderr);
  });
  const line = await new Promise((resolve, reject) => {
    lines.once("line", resolve);
    child.once("error", reject);
    child.once("exit", code => reject(new Error("Inventory fixture exited before ready: " + code + ". " + stderr)));
  });
  const value = JSON.parse(line);
  assert.equal(value.processId, child.pid);
  assert.equal(value.helperVisible, true);
  assert.deepEqual([value.helperWidth, value.helperHeight], [0, 0]);
  const options = {
    processId: value.processId, mainWindowId: value.mainWindowId,
    executable: value.executable, environment: process.env, signal: context.signal,
    processProof: { owned: true, profileMatches: true,
      processes: [{ processId: value.processId, startedAt: value.startedAt }] },
  };
  return { value, options };
}

test("Windows Task inventory retains every application HWND and excludes a visible zero-size helper", windowsOnly, async context => {
  const { value, options } = await nativeFixture(context);
  const inventory = await readOwnedTaskWindowInventory(options);
  assert.deepEqual(inventory.map(entry => entry.native.windowId).sort(),
    [...value.applicationWindowIds].sort());
  assert.equal(inventory.some(entry => entry.native.windowId === value.helperWindowId), false);
  assert.equal(inventory.find(entry => entry.native.windowId === value.applicationWindowIds[2])?.title, "任务 B — Sovereign");
  assert.ok(inventory.every(entry => entry.native.processId === value.processId &&
    entry.native.visible && entry.native.physicalClientBounds.width > 0 && entry.native.physicalClientBounds.height > 0));
});

test("Windows Task inventory refuses a main HWND from another live fixture process", windowsOnly, async context => {
  const owned = await nativeFixture(context);
  const foreign = await nativeFixture(context);
  assert.notEqual(owned.value.processId, foreign.value.processId);
  await assert.rejects(readOwnedTaskWindowInventory({
    ...owned.options, mainWindowId: foreign.value.mainWindowId,
  }));
});

test("Windows Task inventory still rejects zero-size windows with the application class", windowsOnly, async context => {
  const { options } = await nativeFixture(context, true);
  await assert.rejects(readOwnedTaskWindowInventory(options),
    error => error.code === "NATIVE_WINDOW_PROBE_INVALID_SHAPE");
});
