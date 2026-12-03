import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  captureProcessIdentity, captureProcessTree, observeProcessExit, launchPinnedImage, readOwnedLaunch, stopExactProcessTree,
} from "../src/upgrade-windows-process.mjs";

const windows = { skip: process.platform !== "win32", timeout: 360_000 };
function fixtureChild(code = "setInterval(() => {}, 1000)") {
  const child = spawn(process.execPath, ["-e", code], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const exited = once(child, "exit");
  return { child, exited };
}
async function closeChild({ child, exited }) {
  if (child.exitCode === null && child.signalCode === null) child.kill();
  await exited;
}

test("exact process stop refuses a changed birth, session, executable and parent before mutation", windows, async () => {
  const fixture = fixtureChild();
  try {
    const pin = await captureProcessIdentity(fixture.child.pid);
    assert.deepEqual(await observeProcessExit([pin]), [false]);
    // Exit proof needs only the pinned birth, even when full identity fields fail.
    assert.deepEqual(await observeProcessExit([{ ...pin, executable: join(tmpdir(), "unavailable.exe"), sessionId: pin.sessionId + 1 }]), [false]);
    assert.deepEqual(await observeProcessExit([{ ...pin, createdAt: "2000-01-01T00:00:00.0000000Z" }]), [true]);
    for (const changed of [
      { createdAt: "2000-01-01T00:00:00.0000000Z" },
      { sessionId: pin.sessionId + 1 },
      { executable: join(tmpdir(), "unrelated-upgrade-fixture.exe") },
      { parentProcessId: pin.parentProcessId + 1 },
    ]) {
      await assert.rejects(() => stopExactProcessTree({ root: { ...pin, ...changed } }), { code: "PROCESS_IDENTITY_CHANGED", operation: "stop", stage: "stop-validate", processId: pin.pid });
      assert.equal((await captureProcessIdentity(pin.pid)).createdAt, pin.createdAt);
    }
    const result = await stopExactProcessTree({ root: pin });
    assert.equal(result.allRequestedExited, true);
    assert.equal(result.processes[0].observation, "owned-handle-signaled");
    await fixture.exited;
    assert.deepEqual(await observeProcessExit([pin]), [true]);
  } finally { await closeChild(fixture); }
});

test("capture reports an exited process as absent while another holder keeps its handle open", windows, async () => {
  const holder = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "$i=[Diagnostics.ProcessStartInfo]::new($env:ComSpec,'/c exit 0');$i.UseShellExecute=$false;$i.CreateNoWindow=$true;" +
    "$p=[Diagnostics.Process]::Start($i);$h=$p.Handle;$p.WaitForExit();[Console]::Out.WriteLine($p.Id);Start-Sleep 60"],
  { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const exited = once(holder, "exit");
  try {
    const [line] = await once(holder.stdout, "data");
    assert.equal(await captureProcessIdentity(Number(line.toString().trim())), null);
    assert.equal((await captureProcessIdentity(holder.pid)).pid, holder.pid);
  } finally { await closeChild({ child: holder, exited }); }
});

test("a root-only stop proves only its explicit target and leaves an unrelated identical executable running", windows, async () => {
  const fixture = fixtureChild("const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});console.log(c.pid);setInterval(()=>{},1000)");
  const unrelated = fixtureChild();
  let descendant, tree;
  try {
    const unrelatedPin = await captureProcessIdentity(unrelated.child.pid);
    const [line] = await once(fixture.child.stdout, "data");
    descendant = await captureProcessIdentity(Number(line.toString().trim()));
    const root = await captureProcessIdentity(fixture.child.pid);
    tree = await captureProcessTree(root);
    assert.deepEqual(tree.knownDescendants.filter(value => value.executable === root.executable).map(value => value.pid), [descendant.pid]);
    assert.ok(tree.knownDescendants.every(value => value.executable === root.executable || value.executable.toLowerCase() === join(process.env.SystemRoot, "System32", "conhost.exe").toLowerCase()));
    const rootStop = await stopExactProcessTree({ root });
    assert.deepEqual(rootStop.processes.map(value => value.identity.pid), [root.pid]);
    await fixture.exited;
    assert.equal((await captureProcessIdentity(unrelatedPin.pid)).createdAt, unrelatedPin.createdAt);
    const stopped = await stopExactProcessTree({ root: descendant });
    assert.equal(stopped.allRequestedExited, true);
    descendant = null;
  } finally {
    await closeChild(fixture);
    if (tree) await stopExactProcessTree(tree);
    else if (descendant) await stopExactProcessTree({ root: descendant });
    await closeChild(unrelated);
  }
});

test("a fixed tree validates every identity before stopping any member", windows, async () => {
  const fixture = fixtureChild("const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});console.log(c.pid);setInterval(()=>{},1000)");
  let tree;
  try {
    await once(fixture.child.stdout, "data");
    tree = await captureProcessTree(await captureProcessIdentity(fixture.child.pid));
    assert.equal(tree.knownDescendants.filter(value => value.executable === tree.root.executable).length, 1);
    await assert.rejects(() => stopExactProcessTree({ ...tree, knownDescendants: [{ ...tree.knownDescendants[0], sessionId: tree.root.sessionId + 1 }] }), { code: "INVALID_PROCESS_TREE" });
    assert.equal((await captureProcessIdentity(tree.root.pid)).createdAt, tree.root.createdAt);
    const result = await stopExactProcessTree(tree);
    assert.equal(result.processes.length, tree.knownDescendants.length + 1);
    assert.ok(result.processes.every(value => value.observation === "owned-handle-signaled"));
    await fixture.exited; tree = null;
  } finally {
    if (tree) await stopExactProcessTree(tree);
    await closeChild(fixture);
  }
});

test("tree capture excludes stale reused-parent rows before opening a child handle, retaining live children", windows, async () => {
  const fixture = fixtureChild("const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});console.log(c.pid);setInterval(()=>{},1000)");
  let tree, descendant;
  try {
    const [line] = await once(fixture.child.stdout, "data");
    descendant = await captureProcessIdentity(Number(line.toString().trim()));
    const moduleUrl = new URL("../src/upgrade-windows-process.mjs", import.meta.url);
    let source = await readFile(moduleUrl, "utf8");
    source = source.replace('from "./upgrade-image.mjs"', 'from "' + new URL("../src/upgrade-image.mjs", import.meta.url).href + '"');
    source = source.replace('from "./windows-powershell-environment.mjs"', 'from "' + new URL("../src/windows-powershell-environment.mjs", import.meta.url).href + '"');
    source = source.replace("public static ObservedProcess OpenObservedProcess(int pid) {", "public static ObservedProcess OpenObservedProcess(int pid) {\n    if(pid==424242)throw new InvalidOperationException(\"STALE_CHILD_HANDLE_OPENED\");");
    source = source.replace("function Execute {", String.raw`function Get-CimInstance {
  param($ClassName,$Property)
  CimCmdlets\Get-CimInstance -ClassName $ClassName -Property $Property
  [pscustomobject]@{ProcessId=424242;ParentProcessId=$inputValue.root.pid;CreationDate=[DateTime]'2000-01-01T00:00:00Z'}
}
function Execute {`);
    const adapter = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
    tree = await adapter.captureProcessTree(await captureProcessIdentity(fixture.child.pid));
    assert.ok(tree.knownDescendants.some(value => value.pid === descendant.pid));
    assert.ok(!tree.knownDescendants.some(value => value.pid === 424242));
  } finally {
    if (tree) await stopExactProcessTree(tree);
    else if (descendant) await stopExactProcessTree({ root: descendant });
    await closeChild(fixture);
  }
});

test("pinned native launch persists an exact receipt, survives its launcher and refuses duplicate launches", windows, async () => {
  const folder = await mkdtemp(join(tmpdir(), "sovereign-upgrade-process-"));
  const executable = join(folder, "HarmlessUpgradeFixture.exe");
  const quote = value => "'" + value.replaceAll("'", "''") + "'";
  const source = "public static class HarmlessUpgradeFixture { public static void Main() { System.IO.File.WriteAllText(System.IO.Path.Combine(System.AppDomain.CurrentDomain.BaseDirectory, \"observed-profile.txt\"), System.Environment.GetEnvironmentVariable(\"SCR_USER_DATA_PATH\") ?? \"\"); System.Threading.Thread.Sleep(120000); } }";
  const compile = "$ErrorActionPreference='Stop';Add-Type -TypeDefinition " + quote(source) + " -OutputAssembly " + quote(executable) + " -OutputType WindowsApplication";
  const compiled = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(compile, "utf16le").toString("base64")],
    { encoding: "utf8", windowsHide: true, timeout: 120_000 });
  let pin;
  try {
    assert.equal(compiled.status, 0, compiled.stderr);
    const sha256 = createHash("sha256").update(await readFile(executable)).digest("hex");
    const userDataPath = join(folder, "isolated-profile");
    await mkdir(userDataPath);
    const input = { executable, sha256, transactionId: randomUUID(), role: "candidate", receiptDirectory: folder, userDataPath };
    await assert.rejects(() => launchPinnedImage({ ...input, userDataPath: undefined }), { code: "INVALID_PROCESS_LAUNCH" });
    await assert.rejects(() => launchPinnedImage({ ...input, sha256: "0".repeat(64) }), { code: "PROCESS_IMAGE_PIN_MISMATCH" });
    assert.equal(await readOwnedLaunch(input), null);
    pin = await launchPinnedImage(input);
    const current = await captureProcessIdentity(pin.pid);
    assert.equal(current.createdAt, pin.createdAt);
    const receipt = await readOwnedLaunch(input);
    assert.deepEqual(receipt.process, current);
    assert.equal(receipt.userDataPath, userDataPath);
    assert.equal(await readFile(join(folder, "observed-profile.txt"), "utf8"), userDataPath);
    await assert.rejects(() => readOwnedLaunch({ ...input, userDataPath: join(folder, "another-profile") }), { code: "LAUNCH_RECEIPT_SCOPE_MISMATCH" });
    assert.equal(receipt.mechanism, "win32-breakaway-suspended-durable-receipt");
    const parentNow = await captureProcessIdentity(pin.parentProcessId);
    assert.ok(parentNow === null || parentNow.createdAt > pin.createdAt, "The original launcher has exited; a reused PID is a different identity.");
    const repeated = await launchPinnedImage(input);
    assert.equal(repeated.pid, pin.pid); assert.equal(repeated.repeated, true);
    await assert.rejects(() => readOwnedLaunch({ ...input, transactionId: randomUUID() }), { code: "LAUNCH_RECEIPT_SCOPE_MISMATCH" });
    await stopExactProcessTree({ root: pin });
    await assert.rejects(() => launchPinnedImage(input), { code: "OWNED_LAUNCH_EXITED" });
    pin = null;
  } finally {
    if (pin) await stopExactProcessTree({ root: pin });
    await rm(folder, { recursive: true, force: true });
  }
});
