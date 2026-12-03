import test from "node:test";
import assert from "node:assert/strict";
import { ownedProcessStillMatches, assertOwnedUpgradeTreeExited } from "../src/upgrade-stop-tree.mjs";

const birth = "2026-11-24T00:00:00.0000000Z";
const later = "2026-11-24T00:01:00.0000000Z";
const process = (pid, parentProcessId, fields = {}) => ({ pid, parentProcessId, createdAt: birth, sessionId: 1, executable: "C:\\fixture\\program.exe", ...fields });
const same = (a,b) => a !== null && a.pid === b.pid && a.parentProcessId === b.parentProcessId && a.createdAt === b.createdAt && a.sessionId === b.sessionId && a.executable === b.executable;
const observe = observations => ({ captureIdentity: async pid => observations.get(pid) ?? null, sameIdentity: same });

test("an offline worker refuses every still-live business owner, including recovery images", async () => {
  for (const role of ["original", "candidate", "rollback"]) {
    const root = process(10,1);
    await assert.rejects(assertOwnedUpgradeTreeExited({ root, ...observe(new Map([[10,root]])) }),
      { code: "OWNER_RETIREMENT_REQUIRED" }, role);
  }
});

test("an exited root is insufficient while an exact known descendant is still live", async () => {
  const root = process(10,1), run = process(11,10);
  await assert.rejects(assertOwnedUpgradeTreeExited({ root, known: [run], ...observe(new Map([[11,run]])) }),
    { code: "OWNER_RETIREMENT_REQUIRED" });
});

test("confirmed exit permits replacement without touching reused PIDs", async () => {
  const root = process(10,1), child = process(11,10);
  assert.deepEqual(await assertOwnedUpgradeTreeExited({ root, known: [child],
    ...observe(new Map([[10,{...root,createdAt:later}],[11,{...child,createdAt:later}]])) }), { retired: true });
});

test("same birth with a changed image, parent or session is identity drift rather than exit", async () => {
  const root = process(10,1);
  for (const current of [{...root,executable:"C:\\fixture\\renamed.bak"},{...root,parentProcessId:5},{...root,sessionId:2}]) {
    await assert.rejects(assertOwnedUpgradeTreeExited({ root, ...observe(new Map([[10,current]])) }),
      { code: "PROCESS_IDENTITY_CHANGED" });
  }
  assert.equal(ownedProcessStillMatches(root,null,same),false);
});
