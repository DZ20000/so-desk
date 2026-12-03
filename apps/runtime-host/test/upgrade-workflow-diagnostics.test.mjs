import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { runMaintenanceWorkflow } from "../src/upgrade-workflow.mjs";

async function stoppedWorkerFailure(error) {
  const manifest = { schemaVersion: "scr.maintenance-manifest/v2", original: { manifestSha256: "f".repeat(64) }, transactionId: randomUUID(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
    candidate: { manifestSha256: "a".repeat(64) }, rollback: { manifestSha256: "b".repeat(64) } };
  const journal = { events: [], async append(event) { this.events.push(event); } };
  const state = { transactionId: manifest.transactionId, original: manifest.original, candidate: manifest.candidate, rollback: manifest.rollback,
    phase: "handoff-pending", revision: 0, externalRouteOwner: "main", stopBoundaryCrossed: false, requestedAction: null };
  const api = {
    async status() {
      // Fixture of the native revision-fenced commit; the worker never makes it.
      if (state.phase === "retirement-pending") { state.phase = "stopping"; state.stopBoundaryCrossed = true; state.revision++; }
      return { ...state };
    },
    async progress(value) {
      state.phase = value.phase; state.revision++;
      if (value.phase === "stopping") state.stopBoundaryCrossed = true;
      return { ...state };
    },
  };
  let stops = 0;
  const noEffect = async () => {};
  const effects = {
    prepareImage: noEffect, preflight: noEffect, holdOwner: noEffect, assertOriginal: noEffect, pauseWatchdog: noEffect,
    async stopKnownMain() { if (++stops === 1) throw error; },
    async restoreRollback() { return manifest.rollback; },
    releaseOwner: noEffect, async connectionIntent() { return "resume"; },
    async startImage() { return { pid: 10 }; },
    verifyMain: noEffect, restoreWatchdog: noEffect,
  };
  const result = await runMaintenanceWorkflow({ manifest, journal, api, effects, delay: noEffect });
  assert.equal(result.outcome, "rolled-back");
  return journal.events.find(event => event.name === "worker-failed").data;
}

test("worker recovery retains bounded native stop evidence without persisting the raw error message", async () => {
  const detail = await stoppedWorkerFailure(Object.assign(new Error("private fixture message must not be recorded"), {
    code: "WINDOWS_PROCESS_OPERATION_FAILED", operation: "stop", stage: "stop-descendant-wait", nativeErrorCode: 5, processId: 42,
    commandLine: "private command must not be recorded",
  }));
  assert.deepEqual(detail, { reason: "WINDOWS_PROCESS_OPERATION_FAILED",
    nativeProcess: { operation: "stop", stage: "stop-descendant-wait", nativeErrorCode: 5, processId: 42 } });
  assert.ok(!JSON.stringify(detail).includes("private"));
});

test("unrecognized diagnostic fields cannot enter the durable worker journal", async () => {
  const detail = await stoppedWorkerFailure(Object.assign(new Error("private message"), {
    code: "WINDOWS_PROCESS_OPERATION_FAILED", operation: "stop", stage: "private untrusted field",
    nativeErrorCode: "private code", processId: "private target",
  }));
  assert.deepEqual(detail, { reason: "WINDOWS_PROCESS_OPERATION_FAILED" });
});

for (const scenario of ["ready", "local-only", "stopped", "rollback-stopped", "abort", "rollback", "old-inspection-journal"]) {
  test(`connector readiness advances without an inspection wait: ${scenario}`, async () => {
    let clock = Date.now(), readyReads = 0;
    const manifest = { schemaVersion: "scr.maintenance-manifest/v2", original: { manifestSha256: "f".repeat(64) }, transactionId: randomUUID(), expiresAt: new Date(clock + 600_000).toISOString(),
      candidate: { manifestSha256: "a".repeat(64) }, rollback: { manifestSha256: "b".repeat(64) } };
    const legacy = scenario === "old-inspection-journal";
    const journal = { events: legacy ? [{ name: "stop-intent", data: { offlineDeadline: clock + 480_000 } },
      { name: "inspection-window", data: { inspectionDeadline: clock + 90_000 } }] : [], async append(event) { this.events.push(event); } };
    const state = { transactionId: manifest.transactionId, original: manifest.original, candidate: manifest.candidate, rollback: manifest.rollback,
      phase: legacy ? "maintenance-ready" : "handoff-pending", revision: 0, externalRouteOwner: "main", stopBoundaryCrossed: legacy,
      requestedAction: null, connector: { configured: !["stopped", "local-only"].includes(scenario), localReady: !["stopped", "local-only"].includes(scenario) } };
    const delays = [], installed = [], verified = [];
    const api = {
      async status() {
        if (state.phase === "retirement-pending") { state.phase = "stopping"; state.stopBoundaryCrossed = true; state.revision++; }
        if (state.phase === "maintenance-ready" && readyReads++ > 0 && ["abort", "rollback", "rollback-stopped"].includes(scenario)) state.requestedAction = scenario === "rollback-stopped" ? "rollback" : scenario;
        return { ...state };
      },
      async progress(value) { state.phase = value.phase; state.revision++; if (value.phase === "stopping") state.stopBoundaryCrossed = true; return { ...state }; },
    };
    const noEffect = async () => {};
    const effects = { prepareImage: noEffect, preflight: noEffect, holdOwner: noEffect, assertOriginal: noEffect, pauseWatchdog: noEffect,
      stopKnownMain: noEffect, releaseOwner: noEffect, restoreWatchdog: noEffect,
      async connectionIntent() { return ["stopped", "rollback-stopped"].includes(scenario) ? "stopped" : "resume"; }, async startImage() { return { pid: 10 }; },
      async installCandidate() { installed.push(clock); }, async verifyCandidate() { return manifest.candidate; },
      async restoreRollback() { return manifest.rollback; },
      async verifyMain(kind) { verified.push(kind); return { connectionIntent: scenario === "stopped" ? "stopped" : "resume" }; }, async waitConfirmation() { assert.notEqual(scenario, "stopped"); return {}; } };
    const result = await runMaintenanceWorkflow({ manifest, journal, api, effects, now: () => clock,
      delay: async ms => { delays.push(ms); clock += ms; } });
    assert.equal(result.outcome, ["ready", "local-only"].includes(scenario) ? "confirmed" : scenario === "stopped" ? "completed-offline" : scenario === "rollback-stopped" ? "restored-stopped" : "rolled-back");
    assert.deepEqual(delays, []);
    assert.equal(installed.length, ["ready", "local-only", "stopped"].includes(scenario) ? 1 : 0);
    if (scenario === "rollback-stopped") { assert.deepEqual(verified, []); assert.equal(result.watchdogRestored, true); }
    else assert.ok(verified.includes(["ready", "local-only", "stopped"].includes(scenario) ? "candidate-connected" : "rollback"));
    assert.equal(journal.events.filter(event => event.name === "inspection-window").length, legacy ? 1 : 0);
  });
}

test("a prepared Scheduler trigger has no owner, watchdog or image effects", async () => {
  const manifest = { schemaVersion: "scr.maintenance-manifest/v2", original: { manifestSha256: "f".repeat(64) }, transactionId: randomUUID(), candidate: { manifestSha256: "a" }, rollback: { manifestSha256: "b" } };
  const journal = { events: [], async append() { assert.fail("Prepared trigger must not write a worker event."); } };
  const api = { async status() { return { ...manifest, phase: "prepared", requestedAction: null }; } };
  const effects = new Proxy({}, { get() { assert.fail("Prepared trigger must not acquire resources."); } });
  assert.deepEqual(await runMaintenanceWorkflow({ manifest, journal, api, effects }), { outcome: "prepared" });
});

for (const healthyOriginal of [true, false]) {
  test(`native retirement timeout ${healthyOriginal ? "returns the healthy owner and watchdog" : "retains partial-exit recovery"}`, async () => {
    let clock = Date.now();
    const manifest = { schemaVersion: "scr.maintenance-manifest/v2", original: { manifestSha256: "f".repeat(64) }, transactionId: randomUUID(), expiresAt: new Date(clock + 600_000).toISOString(),
      candidate: { manifestSha256: "a" }, rollback: { manifestSha256: "b" } };
    const state = { ...manifest, phase: "handoff-pending", revision: 0, externalRouteOwner: "main",
      stopBoundaryCrossed: false, requestedAction: null };
    const journal = { events: [], async append(event) { this.events.push(event); } };
    const calls = [];
    const api = { async status() { return { ...state }; }, async progress(value) {
      Object.assign(state, { phase: value.phase, revision: state.revision + 1 }); return { ...state };
    } };
    const effects = {
      async prepareImage() {}, async preflight() {}, async holdOwner() {}, async assertOriginal() {}, async pauseWatchdog() { calls.push("pause"); },
      async stopKnownMain() { throw Object.assign(new Error(), { code: "OWNER_RETIREMENT_REQUIRED" }); },
      async assertOriginalServing() { calls.push("original-health"); if (!healthyOriginal) throw Object.assign(new Error(), { code: "ORIGINAL_PARTIALLY_EXITED" }); },
      async verifyOriginal() { return manifest.original; },
      async releaseOwner() { calls.push("release"); },
      async restoreWatchdog() { calls.push("resume-watchdog"); },
      async reportRecoveryFailure() { calls.push("notify"); }, async suspendRecovery() { calls.push("suspend-recovery"); },
      async installCandidate() { assert.fail("No file may be replaced before an actual owner exit."); },
    };
    const operation = runMaintenanceWorkflow({ manifest, journal, api, effects, now: () => clock,
      delay: async ms => { clock += ms; } });
    if (healthyOriginal) {
      assert.equal((await operation).outcome, "aborted");
      assert.deepEqual(calls, ["pause", "original-health", "release", "resume-watchdog"]);
    } else {
      assert.equal((await operation).outcome, "recovery-blocked");
      assert.deepEqual(calls, ["pause", "original-health", "resume-watchdog", "notify", "suspend-recovery"]);
      assert.ok(journal.events.some(event => event.name === "recovery-blocked"));
    }
    assert.ok(!journal.events.some(event => event.name === "main-stopped" || event.name === "candidate-installed"));
  });
}

test("explicit local recovery retries keep evidence bounded and complete once exit is proven", async () => {
  const manifest = { schemaVersion: "scr.maintenance-manifest/v2", transactionId: randomUUID(),
    expiresAt: new Date(Date.now() + 600_000).toISOString(), original: { manifestSha256: "f" },
    candidate: { manifestSha256: "a" }, rollback: { manifestSha256: "b" } };
  const state = { ...manifest, phase: "retirement-pending", revision: 1, externalRouteOwner: "main",
    stopBoundaryCrossed: false, requestedAction: null };
  // Each scheduled run reopens the journal with canonically ordered keys.
  const canonical = value => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  const stored = [{ name: "retirement-waiting" }];
  let blocked = true;
  const api = { async status() { return { ...state }; }, async progress(value) { state.phase = value.phase; state.revision++; return { ...state }; } };
  const effects = {
    async stopKnownMain() { if (blocked) throw Object.assign(new Error(), { code: "PROCESS_OBSERVATION_FAILED", operation: "capture", stage: "capture", processId: 42 }); },
    async verifyOriginal() { return manifest.original; }, async releaseOwner() {}, async connectionIntent() { return "resume"; },
    async startImage() { return { pid: 10 }; }, async verifyMain() {}, async restoreWatchdog() {},
    async reportRecoveryFailure() {}, async suspendRecovery() {},
  };
  const run = () => runMaintenanceWorkflow({ manifest, api, effects,
    journal: { events: stored.map(canonical), async append(event) { stored.push(event); this.events.push(event); } } });
  assert.equal((await run()).outcome, "recovery-blocked");
  assert.equal((await run()).outcome, "recovery-blocked");
  const bounded = stored.length;
  for (let attempt = 0; attempt < 20; attempt++) assert.equal((await run()).outcome, "recovery-blocked");
  assert.equal(stored.length, bounded);
  blocked = false;
  assert.equal((await run()).outcome, "aborted");
  assert.equal(stored.at(-1).name, "aborted");
});

test("pre-stop recovery verifies and relaunches original, never the compatible rollback", async () => {
  const manifest = { schemaVersion: "scr.maintenance-manifest/v2", transactionId: randomUUID(),
    expiresAt: new Date(Date.now() + 600_000).toISOString(), original: { manifestSha256: "f" },
    candidate: { manifestSha256: "a" }, rollback: { manifestSha256: "b" } };
  const state = { ...manifest, phase: "retirement-pending", revision: 1, externalRouteOwner: "main",
    stopBoundaryCrossed: false, requestedAction: "abort" };
  const journal = { events: [{ name: "retirement-waiting" }], async append(event) { this.events.push(event); } };
  const calls = [];
  const api = { async status() { return { ...state }; }, async progress(value) {
    assert.equal(value.phase, "aborted"); assert.deepEqual(value.verification, manifest.original);
    Object.assign(state, { phase: value.phase, requestedAction: null }); return { ...state };
  } };
  const effects = {
    async stopKnownMain() { calls.push("original-exit-proven"); },
    async verifyOriginal() { return manifest.original; },
    async releaseOwner() {}, async connectionIntent() { return "resume"; },
    async startImage(role) { assert.equal(role, "original"); calls.push(role); return { pid: 10 }; },
    async verifyMain(stage) { assert.equal(stage, "original"); }, async restoreWatchdog() {},
    async restoreRollback() { assert.fail("The installed image was never switched."); },
  };
  assert.equal((await runMaintenanceWorkflow({ manifest, journal, api, effects })).outcome, "aborted");
  assert.deepEqual(calls, ["original-exit-proven", "original"]);
});

test("a v1 journal cannot execute image or owner effects in the new worker", async () => {
  const effects = new Proxy({}, { get() { assert.fail("Legacy recovery is read-only."); } });
  await assert.rejects(runMaintenanceWorkflow({ manifest: { schemaVersion: "scr.maintenance-manifest/v1" }, effects }),
    { code: "LEGACY_TRANSACTION_READ_ONLY" });
});

test("a failed real-process recovery preflight leaves the original running and never pauses its watchdog", async () => {
  const manifest = { schemaVersion: "scr.maintenance-manifest/v2", transactionId: randomUUID(), expiresAt: new Date(Date.now()+60000).toISOString(),
    original: { manifestSha256: "f" }, candidate: { manifestSha256: "a" }, rollback: { manifestSha256: "b" } };
  const state = { ...manifest, phase: "handoff-pending", revision: 0, requestedAction: null, stopBoundaryCrossed: false, externalRouteOwner: "main" };
  const journal = { events: [], async append(event) { this.events.push(event); } };
  const calls = [];
  const api = { async status() { return {...state}; }, async progress(value) { state.phase=value.phase; return {...state}; } };
  const effects = { async prepareImage() {}, async preflight() { calls.push("preflight"); throw Object.assign(new Error(),{code:"PROCESS_OBSERVATION_FAILED"}); },
    async holdOwner() { assert.fail("Preflight must pass before acquiring ownership."); }, async pauseWatchdog() { assert.fail("Do not pause after a failed preflight."); },
    async verifyOriginal() { return manifest.original; }, async releaseOwner() {}, async restoreWatchdog() { calls.push("watchdog-restored"); },
    async startImage() { assert.fail("The original is still running."); }, async stopKnownMain() { assert.fail("No retirement may be attempted."); } };
  assert.equal((await runMaintenanceWorkflow({manifest,journal,api,effects})).outcome,"aborted");
  assert.deepEqual(calls,["preflight","watchdog-restored"]);
  assert.ok(!journal.events.some(event=>event.name==="retirement-waiting"));
});

for (const failedEmergency of [false,true]) {
  test(`blocked recovery restores the watchdog and withdraws its trigger${failedEmergency ? " even after emergency recovery fails" : ""}`,async()=>{
    const manifest={schemaVersion:"scr.maintenance-manifest/v2",transactionId:randomUUID(),original:{manifestSha256:"f"},candidate:{manifestSha256:"a"},rollback:{manifestSha256:"b"}};
    const state={...manifest,phase:"stopping",revision:0,requestedAction:null,stopBoundaryCrossed:true,externalRouteOwner:"main"};
    const journal={events:[{name:"stop-intent",data:{offlineDeadline:Date.now()+60000}}],async append(event){this.events.push(event);}};
    const calls=[];
    const api={async status(){return {...state};},async progress(value){state.phase=value.phase;return {...state};}};
    const effects={async stopKnownMain(mode){assert.equal(mode,"recover");throw Object.assign(new Error(),{code:failedEmergency?"MAINTENANCE_HOST_UNAVAILABLE":"RECOVERY_RETIREMENT_TIMEOUT"});},
      async emergencyRestore(){calls.push("emergency");throw Object.assign(new Error(),{code:"EMERGENCY_FAILED"});},
      async restoreWatchdog(){calls.push("watchdog");},async reportRecoveryFailure(detail){calls.push("notification");assert.equal(detail.watchdogRestored,true);},
      async suspendRecovery(){calls.push("remove-worker-trigger");}};
    const result=await runMaintenanceWorkflow({manifest,journal,api,effects});
    assert.equal(result.outcome,"recovery-blocked");assert.equal(result.requiresLocalRepair,true);
    assert.deepEqual(calls,failedEmergency?["emergency","watchdog","notification","remove-worker-trigger"]:["watchdog","notification","remove-worker-trigger"]);
    assert.equal(state.phase,"failed");
    if(failedEmergency){
      calls.length=0;
      effects.suspendRecovery=async()=>{calls.push("remove-worker-trigger");throw Object.assign(new Error(),{code:"SCHEDULED_TASK_OPERATION_FAILED"});};
      await assert.rejects(runMaintenanceWorkflow({manifest,journal,api,effects}),{code:"SCHEDULED_TASK_OPERATION_FAILED"});
      assert.deepEqual(calls,["emergency","watchdog","remove-worker-trigger"]);
    }
  });
}

for (const evidence of ["never-started", "host-started", "launch-intent", "receipt", "rollback-started", "legacy-unknown"]) {
  test(`post-stop recovery selects the data-safe fixed image: ${evidence}`,async()=>{
    const manifest={schemaVersion:"scr.maintenance-manifest/v2",transactionId:randomUUID(),original:{manifestSha256:"f"},candidate:{manifestSha256:"a"},rollback:{manifestSha256:"b"}};
    const state={...manifest,phase:"switching",revision:0,requestedAction:null,stopBoundaryCrossed:true,externalRouteOwner:"main",
      ...(evidence!=="legacy-unknown"?{candidateStartAuthorized:evidence==="host-started"}:{})};
    const journal={events:[{name:"stop-intent",data:{offlineDeadline:Date.now()+60000}},
      ...(evidence==="launch-intent"?[{name:"candidate-launch-intent"}]:evidence==="rollback-started"?[{name:"rollback-launched"}]:[])],async append(event){this.events.push(event);}};
    const calls=[];
    const api={async status(){return {...state};},async progress(value){state.phase=value.phase;return {...state};}};
    const role=evidence==="never-started"?"original":"rollback";
    const effects={async stopKnownMain(){},async hasProfileLaunch(){return evidence==="receipt";},
      async restoreOriginal(){calls.push("restore-original");return manifest.original;},async restoreRollback(){calls.push("restore-rollback");return manifest.rollback;},
      async releaseOwner(){},async connectionIntent(){return "resume";},async startImage(value){calls.push("start-"+value);return {pid:10};},
      async verifyMain(value){calls.push("verify-"+value);},async restoreWatchdog(){calls.push("watchdog");}};
    const result=await runMaintenanceWorkflow({manifest,journal,api,effects});
    assert.equal(result.outcome,role==="original"?"restored-original":"rolled-back");
    assert.equal(result.recoveryImage,role);assert.deepEqual(result.verifiedRelease,manifest[role]);
    assert.deepEqual(calls,["restore-"+role,"start-"+role,"verify-"+role,"watchdog"]);
    assert.equal(journal.events.find(event=>event.name==="recovery-image-selected").data.role,role);
  });
}

test("an interrupted original restoration retains its image selection on explicit recovery re-entry",async()=>{
  const manifest={schemaVersion:"scr.maintenance-manifest/v2",transactionId:randomUUID(),original:{manifestSha256:"f"},candidate:{manifestSha256:"a"},rollback:{manifestSha256:"b"}};
  const state={...manifest,phase:"switching",revision:0,requestedAction:null,stopBoundaryCrossed:true,candidateStartAuthorized:false,externalRouteOwner:"main"};
  const journal={events:[{name:"stop-intent",data:{offlineDeadline:Date.now()+60000}}],async append(event){this.events.push(event);}};
  const api={async status(){return {...state};},async progress(value){state.phase=value.phase;return {...state};}};
  let interrupted=true;
  const effects={async stopKnownMain(){},async hasProfileLaunch(){return false;},
    async restoreOriginal(){if(interrupted)throw Object.assign(new Error(),{code:"RESTORE_INTERRUPTED"});return manifest.original;},
    async restoreRollback(){assert.fail("A retry must not change the durably selected original into compatibility bytes.");},
    async releaseOwner(){},async connectionIntent(){return "resume";},async startImage(role){assert.equal(role,"original");return {pid:10};},
    async verifyMain(){},async restoreWatchdog(){},async reportRecoveryFailure(){},async suspendRecovery(){}};
  assert.equal((await runMaintenanceWorkflow({manifest,journal,api,effects})).outcome,"recovery-blocked");
  interrupted=false;
  assert.equal((await runMaintenanceWorkflow({manifest,journal,api,effects})).outcome,"restored-original");
  assert.equal(journal.events.filter(event=>event.name==="recovery-image-selected").length,1);
});

test("candidate launch requires a durable intent even when the host has already authorized startup",async()=>{
  const manifest={schemaVersion:"scr.maintenance-manifest/v2",transactionId:randomUUID(),expiresAt:new Date(Date.now()+60000).toISOString(),original:{manifestSha256:"f"},candidate:{manifestSha256:"a"},rollback:{manifestSha256:"b"}};
  const state={...manifest,phase:"handoff-pending",revision:0,requestedAction:null,stopBoundaryCrossed:false,candidateStartAuthorized:false,externalRouteOwner:"main",connector:{configured:false}};
  const journal={events:[],async append(event){if(["candidate-launch-intent","rollback-launch-intent"].includes(event.name))throw Object.assign(new Error(),{code:"JOURNAL_WRITE_FAILED"});this.events.push(event);}};
  const api={async status(){if(state.phase==="retirement-pending"){state.phase="stopping";state.stopBoundaryCrossed=true;}return {...state};},
    async progress(value){state.phase=value.phase;if(value.phase==="starting")state.candidateStartAuthorized=true;return {...state};}};
  const noop=async()=>{};
  const effects={prepareImage:noop,preflight:noop,holdOwner:noop,assertOriginal:noop,pauseWatchdog:noop,stopKnownMain:noop,installCandidate:noop,
    async restoreOriginal(){assert.fail("Startup authorization must retain the compatible rollback even if its launch intent was not stored.");},
    async restoreRollback(){return manifest.rollback;},releaseOwner:noop,async connectionIntent(){return "resume";},
    async startImage(role){assert.equal(role,"rollback");return {pid:10};},verifyMain:noop,restoreWatchdog:noop};
  assert.equal((await runMaintenanceWorkflow({manifest,journal,api,effects,delay:noop})).outcome,"rolled-back");
  assert.ok(!journal.events.some(event=>event.name==="candidate-launched"));
});
