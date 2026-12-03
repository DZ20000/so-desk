// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopApprovalView, SovereignApprovalApi } from "../../../src/shared.js";
import type {} from "../../../src/renderer/global.js";

const here = dirname(fileURLToPath(import.meta.url));
const templates = {
  electron: readFileSync(resolvePath(here, "../../../src/renderer/approval.html"), "utf8"),
  tauri: readFileSync(resolvePath(here, "../../../../desktop-tauri/approval.html"), "utf8"),
};
const now = Date.parse("2026-01-01T12:00:00Z");
const request: DesktopApprovalView = {
  id: "approval-test-exact-id", toolName: "files.replace", title: "Guarded file change", message: "Review file change",
  detail: "A bounded replacement", requestedAt: new Date(now).toISOString(), expiresAt: new Date(now + 60_000).toISOString(),
  burstDetected: false, context: {
    requesterId: "agent-test", workspaceId: "workspace-test", permissionLevel: "consequential", destructive: false,
    sideEffect: "writes file", target: { kind: "path", value: "src/main.ts" },
  },
};
function templateBody(html: string): string {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  parsed.querySelector("script")?.remove();
  return parsed.body.innerHTML.trim();
}
beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers({ now });
  localStorage.clear();
  for (const key of Object.keys(document.documentElement.dataset)) delete document.documentElement.dataset[key];
  document.documentElement.removeAttribute("style");
  vi.stubGlobal("matchMedia", vi.fn(() => ({
    matches: false, media: "(prefers-color-scheme: dark)", addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })));
});
afterEach(() => {
  window.dispatchEvent(new Event("beforeunload"));
  vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals();
  document.body.innerHTML = "";
  Reflect.deleteProperty(window, "sovereignApproval");
});
async function mount(kind: keyof typeof templates, value: DesktopApprovalView | null = request, overrides: Partial<SovereignApprovalApi> = {}) {
  document.body.innerHTML = templateBody(templates[kind]);
  const api = { getCurrent: vi.fn().mockResolvedValue(value), resolve: vi.fn().mockResolvedValue(undefined),
    dismiss: vi.fn().mockResolvedValue(undefined), ...overrides };
  Object.defineProperty(window, "sovereignApproval", { value: api, configurable: true });
  await import("../../../src/renderer/approval.js");
  await Promise.resolve(); await Promise.resolve();
  return api;
}
const button = (id: string) => document.getElementById(id) as HTMLButtonElement;

describe("shared independent approval template", () => {
  it("keeps one exact body contract for Electron and Tauri, with their original strict CSPs and entrypoints", () => {
    expect(templateBody(templates.electron)).toBe(templateBody(templates.tauri));
    for (const html of Object.values(templates)) {
      const parsed = new DOMParser().parseFromString(html, "text/html");
      expect(parsed.querySelectorAll("details, select")).toHaveLength(0);
      const policy = parsed.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute("content")!;
      expect(policy).toContain("script-src 'self'");
      expect(policy).toContain("style-src 'self'");
      expect(policy).not.toMatch(/unsafe-inline|unsafe-eval/);
    }
    expect(templates.electron).toContain('src="./approval.ts"');
    expect(templates.tauri).toContain('src="./src/approval.ts"');
  });

  it.each(["electron", "tauri"] as const)("mounts the actual %s body and focuses Deny without sending any decision", async kind => {
    const api = await mount(kind);
    const dialog = document.querySelector<HTMLElement>('[data-testid="approval-dialog"]')!;
    expect(dialog.dataset.phase).toBe("pending");
    expect(dialog.dataset.requestId).toBe(request.id);
    expect(document.querySelector('[data-testid="approval-requester"]')?.textContent).toBe("agent-test");
    expect(document.querySelector('[data-testid="approval-target"]')?.textContent).toBe("src/main.ts");
    expect(document.activeElement).toBe(button("approval-deny"));
    expect(button("approval-allow").disabled).toBe(false);
    expect(api.getCurrent).toHaveBeenCalledTimes(1);
    expect(api.resolve).not.toHaveBeenCalled();
    expect(api.dismiss).not.toHaveBeenCalled();
  });

  it("renders untrusted requester and target text without creating elements", async () => {
    await mount("tauri", { ...request, context: { ...request.context!, requesterId: "<script>bad()</script>", target: { kind: "path", value: "<img src=x onerror=bad()>" } } });
    expect(document.getElementById("approval-requester")?.textContent).toBe("<script>bad()</script>");
    expect(document.getElementById("approval-target")?.textContent).toBe("<img src=x onerror=bad()>");
    expect(document.body.querySelectorAll("script, img")).toHaveLength(0);
  });

  it("wires the real denial button to one exact decision and disables repeated input", async () => {
    const api = await mount("tauri");
    button("approval-deny").click(); button("approval-deny").click();
    await Promise.resolve();
    expect(api.resolve).toHaveBeenCalledExactlyOnceWith(request.id, "deny");
    expect(button("approval-deny").disabled).toBe(true);
    expect(button("approval-allow").disabled).toBe(true);
  });

  it("keeps a lost decision acknowledgement uncertain and never retries it", async () => {
    const resolve = vi.fn().mockRejectedValue(new Error("acknowledgement lost"));
    await mount("tauri", request, { resolve });
    button("approval-allow").click(); await Promise.resolve(); await Promise.resolve();
    expect(document.querySelector<HTMLElement>(".approval-shell")!.dataset.phase).toBe("uncertain");
    expect(button("approval-allow").hidden).toBe(true);
    button("approval-allow").click();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(resolve).toHaveBeenCalledExactlyOnceWith(request.id, "allow-once");
  });

  it("collapses details on the first Escape and restores its trigger focus before allowing dismissal", async () => {
    const api = await mount("tauri");
    const trigger = button("approval-detail-toggle");
    trigger.click();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById("approval-detail-panel")!.hidden).toBe(false);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
    expect(api.dismiss).not.toHaveBeenCalled();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(api.dismiss).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("offers only close/return recovery when no request exists", async () => {
    const api = await mount("tauri", null);
    expect(document.querySelector<HTMLElement>(".approval-shell")!.dataset.phase).toBe("unavailable");
    expect(button("approval-allow").hidden).toBe(true);
    expect(button("approval-return").hidden).toBe(false);
    button("approval-return").click();
    expect(api.dismiss).toHaveBeenCalledExactlyOnceWith(true);
    expect(api.resolve).not.toHaveBeenCalled();
  });

  it("loads Chinese dark-mode preferences without persisting or granting anything", async () => {
    localStorage.setItem("sovereign.ui.settings.v1", JSON.stringify({ language: "zh-CN", theme: "dark", uiScale: 1.5, fontScale: 1.2 }));
    const api = await mount("tauri");
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.uiScale).toBe("1.5");
    expect(document.documentElement.dataset.fontScale).toBe("1.2");
    expect(button("approval-deny").textContent).toBe("拒绝");
    expect(document.getElementById("approval-target-label")?.textContent).toBe("目标");
    expect(api.resolve).not.toHaveBeenCalled();
  });
});
