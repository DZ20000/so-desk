// Fixed process identities only. Runtime adapters supply the Windows operations;
// no process discovery or command is accepted from a remote maintenance tool.
const identityKey = value => value.pid + ":" + value.createdAt;
function fail(code) { throw Object.assign(new Error(code), { code }); }

/** A renamed image can retain its PID and birth. That is drift, not proof of exit. */
export function ownedProcessStillMatches(expected, current, sameIdentity) {
  if (current === null) return false;
  if (current.pid !== expected.pid) fail("PROCESS_IDENTITY_CHANGED");
  if (current.createdAt !== expected.createdAt) return false;
  if (!sameIdentity(current, expected)) fail("PROCESS_IDENTITY_CHANGED");
  return true;
}

/**
 * Native retirement owns the live-resource decision. The offline file worker
 * may proceed only after every exact known main-process identity has exited.
 * Reused PIDs are ignored; no process is stopped by this check.
 */
export async function assertOwnedUpgradeTreeExited({ root, known = [], captureIdentity, sameIdentity }) {
  const observed = new Set();
  for (const expected of [root, ...known]) {
    const key = identityKey(expected);
    if (observed.has(key)) continue;
    observed.add(key);
    if (ownedProcessStillMatches(expected, await captureIdentity(expected.pid), sameIdentity)) {
      fail("OWNER_RETIREMENT_REQUIRED");
    }
  }
  return { retired: true };
}
