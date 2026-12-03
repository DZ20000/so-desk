// @vitest-environment jsdom
import "./environment.js";
import { I18nProvider } from "@lingui/react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DesktopTaskAttachmentReference } from "../../../src/shared.js";
import { activateLocale, i18n } from "../../../src/renderer/i18n/index.js";
import { CoordinationPanel } from "../../../src/renderer/features/tasks/InspectorCoordination.js";
import { mergeTaskCoordinationLatestPage, validateTaskCoordinationInbox } from "../../../src/renderer/features/tasks/coordination-integrity.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { coordinationPage } from "../../task-coordination-test-fixture.js";
import { QueryWrapper, setupTaskApi, writeCalls } from "./harness.js";

const context = vi.hoisted(() => ({ taskWindow: false }));
vi.mock("../../../src/renderer/platform/window-context.js", () => ({ isTaskWindow: () => context.taskWindow }));
const reference: DesktopTaskAttachmentReference = {
  id: "shared-reference", taskId: "sender", name: "window-review.png", path: "artifacts/window-review.png",
  source: "file", scope: "workspace", mediaType: "image/png", sizeBytes: 42, modifiedAt: "2026-08-30T00:00:00.000Z",
};
function Provider({ children }: { children: ReactNode }) {
  return <I18nProvider i18n={i18n}><QueryWrapper>{children}</QueryWrapper></I18nProvider>;
}
function setup() {
  const f = setupTaskApi();
  f.api.getTaskCoordinationInbox.mockResolvedValue(coordinationPage("recipient-task", { attachments: [reference] }));
  const api = Object.assign(f.api, {
    getTaskAttachmentCapabilities: vi.fn(async () => ({
      schemaVersion: "scr.task-attachments/v1" as const, maxAttachments: 8, maxClipboardImageBytes: 6291456,
    })),
    inspectTaskAttachments: vi.fn(async () => [{ reference, state: "missing" as const }]),
    sendTaskUserMessageWithAttachments: vi.fn(),
  });
  return { ...f, api };
}
beforeEach(() => { activateLocale("en"); context.taskWindow = false; });
afterEach(() => { cleanup(); queryClient.clear(); });

it("renders advisory references and checks the original source Task without sending or acknowledging", async () => {
  const f = setup();
  render(<CoordinationPanel taskId="recipient-task" active />, { wrapper: Provider });
  await screen.findByText(reference.name);
  expect(screen.getByText(reference.path)).toBeDefined();
  expect(f.api.inspectTaskAttachments).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("attachment-inspect"));
  await screen.findByText("The original location is unavailable. The file may have moved or been deleted.");
  expect(f.api.inspectTaskAttachments).toHaveBeenCalledExactlyOnceWith("sender", ["shared-reference"]);
  expect(writeCalls(f.api)).toBe(0);
  expect(f.api.sendTaskUserMessageWithAttachments).not.toHaveBeenCalled();
});

it("keeps source references visible in an independent window without crossing its native Task boundary", async () => {
  const f = setup(); context.taskWindow = true;
  render(<CoordinationPanel taskId="recipient-task" active />, { wrapper: Provider });
  await screen.findByText(reference.name);
  expect(screen.getByText(reference.path)).toBeDefined();
  expect(screen.queryByTestId("attachment-inspect")).toBeNull();
  expect(screen.getByText("Check references from the sending task in Workbench.")).toBeDefined();
  expect(f.api.inspectTaskAttachments).not.toHaveBeenCalled();
  expect(f.api.getTaskAttachmentCapabilities).not.toHaveBeenCalled();
  expect(writeCalls(f.api)).toBe(0);
});

it("accepts legacy omission and immutable workspace references", () => {
  expect(() => validateTaskCoordinationInbox("recipient-task", coordinationPage())).not.toThrow();
  const page = coordinationPage("recipient-task", { attachments: [reference] });
  expect(() => validateTaskCoordinationInbox("recipient-task", page)).not.toThrow();
  expect(mergeTaskCoordinationLatestPage(page, structuredClone(page)).messages[0]?.attachments).toEqual([reference]);
});

it.each([
  ["wrong source task", [{ ...reference, taskId: "other" }]],
  ["external single-file grant", [{ ...reference, scope: "single-file" }]],
  ["duplicate identity", [reference, reference]],
  ["oversized collection", Array.from({ length: 9 }, (_, index) => ({ ...reference, id: "ref-" + index }))],
  ["invalid file size", [{ ...reference, sizeBytes: -1 }]],
  ["non-array payload", { path: reference.path }],
] as const)("rejects a %s before adopting coordination history", (_name, attachments) => {
  const page = coordinationPage();
  Object.assign(page.messages[0]!, { attachments });
  expect(() => validateTaskCoordinationInbox("recipient-task", page)).toThrow();
});

it("does not replace a retained attachment snapshot when the same message returns different references", () => {
  const page = coordinationPage("recipient-task", { attachments: [reference] });
  const changed = coordinationPage("recipient-task", { attachments: [{ ...reference, path: "elsewhere.png" }] });
  expect(() => mergeTaskCoordinationLatestPage(page, changed)).toThrow(/snapshots changed/);
  expect(page.messages[0]?.attachments).toEqual([reference]);
});
