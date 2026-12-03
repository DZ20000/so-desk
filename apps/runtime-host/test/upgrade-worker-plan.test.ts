import { createHash, randomUUID } from "node:crypto";
import { link, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { maintenanceManifestDigest, parseMaintenanceManifest } from "@sovereign/update-core";
import { parseUpgradeWorkerPlan, readPinnedUpgradeJson } from "../src/upgrade-worker-plan.js";

function fixture() {
  const transactionId=randomUUID(),installRoot=resolve("fixture-install"),userDataPath=resolve("fixture-profile");
  const stateDirectory=join(userDataPath,"maintenance","transactions",transactionId);
  const manifest=parseMaintenanceManifest({schemaVersion:"scr.maintenance-manifest/v2",transactionId,ownerId:"S-1-5-21-1000",
    createdAt:"2026-11-24T12:00:00.000Z",expiresAt:"2026-11-24T13:00:00.000Z",
    original:{releaseId:"original",manifestSha256:"f".repeat(64)},
    candidate:{releaseId:"candidate",manifestSha256:"c".repeat(64)},rollback:{releaseId:"rollback",manifestSha256:"d".repeat(64)},
    executionPolicy:"current-user-fixed-transaction"});
  const root={pid:11,parentProcessId:10,createdAt:"2026-11-24T12:00:00.0000000Z",sessionId:1,executable:join(installRoot,"sovereign-desktop-tauri.exe")};
  const connector={pid:12,parentProcessId:11,createdAt:"2026-11-24T12:00:01.0000000Z",sessionId:1,executable:join(installRoot,"connector.exe")};
  const health={runtimeVersion:"0.1.8",toolCount:1,manifestDigest:"e".repeat(64)};
  const plan={schemaVersion:"scr.upgrade-worker-plan/v2",transactionId,installRoot,userDataPath,imagePlan:{},
    owner:{schemaVersion:"scr.maintenance-owner/v1",transactionId,stateDirectory,manifestSha256:maintenanceManifestDigest(manifest),
      expiresAt:manifest.expiresAt,generation:1,owner:"maintenance"},
    original:{root,descendants:[connector]},originalConnector:connector,rollbackSettingsSha256:"a".repeat(64),
    watchdog:null,originalHealth:{...health,manifestDigest:"f".repeat(64)},candidateHealth:health,rollbackHealth:health,hostTaskReceipt:{}};
  return {plan,manifest,stateDirectory};
}
describe("fixed prior connection plan",()=>{
  it("accepts only a full original descendant identity and settings digest",()=>{
    const f=fixture(),parsed=parseUpgradeWorkerPlan(f.plan,f.manifest,f.stateDirectory);
    expect(parsed.originalConnector).toEqual(f.plan.originalConnector);
    expect(parsed.rollbackSettingsSha256).toBe("a".repeat(64));
  });
  it("requires a separately fixed original health observation",()=>{
    const f=fixture(),{originalHealth,...incomplete}=f.plan;
    expect(()=>parseUpgradeWorkerPlan(incomplete,f.manifest,f.stateDirectory)).toThrow();
    const parsed=parseUpgradeWorkerPlan(f.plan,f.manifest,f.stateDirectory);
    expect(parsed.schemaVersion).toBe("scr.upgrade-worker-plan/v2");
    if(parsed.schemaVersion==="scr.upgrade-worker-plan/v2")expect(parsed.originalHealth).toEqual(originalHealth);
    expect(()=>parseUpgradeWorkerPlan({...f.plan,schemaVersion:"scr.upgrade-worker-plan/v1"},f.manifest,f.stateDirectory)).toThrow();
  });
  it("permits an explicitly absent original connector without a settings claim",()=>{
    const f=fixture();
    expect(parseUpgradeWorkerPlan({...f.plan,originalConnector:null,rollbackSettingsSha256:null},f.manifest,f.stateDirectory).originalConnector).toBeNull();
  });
  it.each(["pid","createdAt","sessionId","parentProcessId","executable"])("rejects an original connector with a different %s",key=>{
    const f=fixture(),value=key==="createdAt"?"2026-11-24T12:00:02.0000000Z":key==="executable"?resolve("other.exe"):99;
    expect(()=>parseUpgradeWorkerPlan({...f.plan,originalConnector:{...f.plan.originalConnector,[key]:value}},f.manifest,f.stateDirectory))
      .toThrowError(expect.objectContaining({code:"INVALID_ORIGINAL_CONNECTOR"}));
  });
  it.each([null,"", "not-a-digest"])("rejects an active original connector without its exact rollback settings pin",pin=>{
    const f=fixture();
    expect(()=>parseUpgradeWorkerPlan({...f.plan,rollbackSettingsSha256:pin},f.manifest,f.stateDirectory))
      .toThrowError(expect.objectContaining({code:"INVALID_ROLLBACK_CONNECTION_PIN"}));
  });
});

describe("fixed worker input files", () => {
  let directory: string;
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "scr-worker-input-")); });
  afterEach(async () => { await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });

  it("reads approved bytes and rejects a changed file at the same path", async () => {
    const path = join(directory, "input.json"), input = { transactionId: randomUUID() };
    const bytes = JSON.stringify(input), sha256 = createHash("sha256").update(bytes).digest("hex");
    await writeFile(path, bytes);
    expect(await readPinnedUpgradeJson(path, sha256)).toEqual(input);
    await writeFile(path, JSON.stringify({ transactionId: randomUUID() }));
    await expect(readPinnedUpgradeJson(path, sha256)).rejects.toMatchObject({ code: "WORKER_INPUT_CHANGED" });
  });

  it("rejects a hard-linked receipt even when no byte digest is supplied", async () => {
    const path = join(directory, "ready.json");
    await writeFile(path, JSON.stringify({ transactionId: randomUUID() }));
    await link(path, join(directory, "alias.json"));
    await expect(readPinnedUpgradeJson(path, null)).rejects.toMatchObject({ code: "UNSAFE_WORKER_INPUT" });
  });
});
