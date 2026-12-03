// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { DesktopRuntimeRollingStatus, RuntimeCandidateUpdateStatus } from "../../../src/shared.js";
import { RuntimeUpdates } from "../../../src/renderer/features/settings/updates.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { activateLocale } from "../../../src/renderer/i18n/index.js";
import { createConnectionApi, renderConnections } from "../connections/component-harness.js";

afterEach(() => { cleanup(); queryClient.clear(); });
it("reads authoritative runtime identity, generation, fence and disabled reason only through explicit diagnostics controls", async () => {
  const f = createConnectionApi();
  const status: RuntimeCandidateUpdateStatus = { schemaVersion: "scr.runtime-candidate-update-status/v1",
    enabled: false, busy: false, trustedKeyCount: 0, highestReleaseSequence: 0, activeReleaseId: null,
    installedReleaseIds: [], inboxReleaseIds: [], lastFailure: null };
  let rolling: DesktopRuntimeRollingStatus = { schemaVersion: "scr.runtime-rolling-service-status/v1",
    enabled: false, busy: false, active: { active: { instanceId: "host-exact", releaseId: "built-in" },
      generation: 7, fencingTokenSha256: "a".repeat(64) }, disabledReason: "Signed cutover unavailable." };
  const api = { ...f.api,
    getRuntimeCandidateUpdateStatus: vi.fn(async () => status),
    getRuntimeRollingStatus: vi.fn(async () => rolling),
    installRuntimeCandidateUpdate: vi.fn(), activateRuntimeCandidateUpdate: vi.fn(),
  };
  Object.defineProperty(window, "sovereign", { configurable: true, value: api });
  renderConnections(<RuntimeUpdates active/>);
  expect(api.getRuntimeRollingStatus).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Runtime Host updates/ }));
  await screen.findByText("host-exact");
  expect(screen.getByText("#7")).toBeDefined();
  expect(screen.getByText("a".repeat(64)).getAttribute("title")).toBe("a".repeat(64));
  expect(screen.getByText("Signed cutover unavailable.")).toBeDefined();
  expect(screen.getByRole("button", { name: "Install" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("button", { name: "Activate" }).hasAttribute("disabled")).toBe(true);
  rolling = { ...rolling, active: { ...rolling.active, generation: 8 } };
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText("#8");
  await act(async () => { activateLocale("zh-CN"); });
  expect(screen.getByText("主机实例")).toBeDefined();
  expect(screen.getByText("隔离令牌 SHA-256")).toBeDefined();
  await waitFor(() => expect(api.getRuntimeRollingStatus).toHaveBeenCalledTimes(2));
  expect(api.installRuntimeCandidateUpdate).not.toHaveBeenCalled();
  expect(api.activateRuntimeCandidateUpdate).not.toHaveBeenCalled();
});
