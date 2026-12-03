import { describe, expect, it } from "vitest";
import type { DesktopRendererUpdateStatus, RuntimeCandidateUpdateStatus } from "../../../src/shared.js";
import { rendererActions, rendererCandidateIds, runtimeActions } from "../../../src/renderer/features/settings/model.js";

const renderer: DesktopRendererUpdateStatus = {
  schemaVersion: "scr.renderer-update-status/v1", enabled: true, shellVersion: "test", bridgeApiVersion: 1,
  trustedKeyCount: 1, highestReleaseSequence: 3, activeRelease: null, builtInActive: true, lastKnownGoodRelease: null,
  installedReleases: [{ releaseId: "candidate", releaseSequence: 3, version: "test", channel: "development", manifestSha256: "a".repeat(64) }],
  inboxReleaseIds: ["inbox", "candidate"], preflightedReleaseIds: [], pendingActivation: null, lastFailure: null,
};
const runtime: RuntimeCandidateUpdateStatus = {
  schemaVersion: "scr.runtime-candidate-update-status/v1", enabled: true, busy: false, trustedKeyCount: 1,
  highestReleaseSequence: 3, activeReleaseId: "active", installedReleaseIds: ["candidate", "active"],
  inboxReleaseIds: ["inbox"], lastFailure: null,
};
describe("update action capabilities", () => {
  it("requires installed and preflighted renderer evidence before activation", () => {
    expect(rendererActions(renderer, "inbox")).toMatchObject({ install: true, preflight: false, activate: false });
    expect(rendererActions(renderer, "candidate")).toMatchObject({ install: false, preflight: true, activate: false });
    expect(rendererActions({ ...renderer, preflightedReleaseIds: ["candidate"] }, "candidate").activate).toBe(true);
    expect(rendererActions({ ...renderer, enabled: false }, "candidate")).toMatchObject({ install: false, preflight: false, activate: false });
  });
  it("prevents update buttons during pending activation while retaining a valid recovery rollback", () => {
    const activeRelease = renderer.installedReleases[0]!;
    const live = { ...renderer, activeRelease, builtInActive: false, preflightedReleaseIds: ["candidate"] };
    expect(rendererActions(live, "candidate")).toMatchObject({ activate: false, rollback: true });
    expect(rendererActions({ ...live, pendingActivation: { releaseId: "candidate", builtIn: false, phase: "activating", startedAtUnixMs: 1 } }, "candidate"))
      .toEqual({ install: false, preflight: false, activate: false, rollback: false });
    expect(rendererActions({ ...live, lastKnownGoodRelease: activeRelease }, "candidate").rollback).toBe(false);
  });
  it("only allows actual Runtime candidates and blocks active, busy or disabled activation", () => {
    expect(runtimeActions(runtime, "candidate")).toEqual({ install: false, activate: true });
    expect(runtimeActions(runtime, "invented")).toEqual({ install: false, activate: false });
    expect(runtimeActions(runtime, "active").activate).toBe(false);
    expect(runtimeActions({ ...runtime, busy: true }, "candidate").activate).toBe(false);
    expect(runtimeActions({ ...runtime, enabled: false }, "inbox").install).toBe(false);
  });
  it("deduplicates installed/inbox identities without inventing a release", () => {
    expect(rendererCandidateIds(renderer)).toEqual(["candidate", "inbox"]);
  });
});
