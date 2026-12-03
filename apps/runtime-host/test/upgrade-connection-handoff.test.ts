import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { verifyUpgradeConnectionHandoff } from "../src/upgrade-connection-handoff.mjs";

function fixture() {
  const path=resolve("fixture-connector.exe"), hash="a".repeat(64);
  const originalConnector={pid:12,createdAt:"2026-11-24T12:00:00.0000000Z",sessionId:1,parentProcessId:10,executable:path};
  const plan={originalConnector,userDataPath:resolve("fixture-profile"),rollbackSettingsSha256:"b".repeat(64)};
  const config={connector:{executablePath:path,trustedExecutableSha256:hash}};
  const captureIdentity=vi.fn(async()=>originalConnector),imageFile=vi.fn(async()=>({sha256:hash}));
  const readSettings=vi.fn(async()=>({autoStart:true,secureTunnelAutoStart:true}));
  return {plan,config,captureIdentity,imageFile,readSettings};
}
describe("original connection and legacy rollback preflight",()=>{
  it("requires the observed owned connector, trusted bytes and exact settings pin",async()=>{
    const f=fixture();
    expect(await verifyUpgradeConnectionHandoff(f)).toBe(true);
    expect(f.captureIdentity).toHaveBeenCalledWith(f.plan.originalConnector.pid);
    expect(f.readSettings).toHaveBeenCalledWith(join(f.plan.userDataPath,"settings.json"),f.plan.rollbackSettingsSha256,262144);
  });
  it("does not infer a connection or inspect settings without a captured connector",async()=>{
    const f=fixture();
    expect(await verifyUpgradeConnectionHandoff({...f,plan:{...f.plan,originalConnector:null}})).toBe(false);
    expect(f.captureIdentity).not.toHaveBeenCalled();expect(f.readSettings).not.toHaveBeenCalled();
  });
  it.each(["pid","createdAt","sessionId","parentProcessId","executable"])("rejects changed connector %s",async key=>{
    const f=fixture();
    const current={...f.plan.originalConnector,[key]:key==="createdAt"?"2026-11-24T12:00:01.0000000Z":key==="executable"?resolve("other.exe"):99};
    f.captureIdentity.mockResolvedValue(current);
    await expect(verifyUpgradeConnectionHandoff(f)).rejects.toMatchObject({code:"ORIGINAL_CONNECTOR_CHANGED"});
    expect(f.readSettings).not.toHaveBeenCalled();
  });
  it("rejects connector bytes that differ from the trusted configured executable",async()=>{
    const f=fixture();f.imageFile.mockResolvedValue({sha256:"c".repeat(64)});
    await expect(verifyUpgradeConnectionHandoff(f)).rejects.toMatchObject({code:"ORIGINAL_CONNECTOR_CHANGED"});
  });
  it.each(["autoStart","secureTunnelAutoStart"])("refuses an unsupported manual legacy rollback before takeover (%s)",async key=>{
    const f=fixture();f.readSettings.mockResolvedValue({autoStart:true,secureTunnelAutoStart:true,[key]:false});
    await expect(verifyUpgradeConnectionHandoff(f)).rejects.toMatchObject({code:"MANUAL_CONNECTION_ROLLBACK_UNSUPPORTED"});
  });
});
