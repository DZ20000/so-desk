import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, extname, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
const root = resolve(process.cwd(), "apps/desktop/src/renderer");
const source = (name: string) => readFileSync(resolve(root, name), "utf8");

function files(directory: string): string[] {
  return readdirSync(resolve(root, directory), { withFileTypes: true }).flatMap(entry => {
    const path = directory + "/" + entry.name;
    return entry.isDirectory() ? files(path) : [path];
  });
}
const v2Files = () => ["app", "features", "platform", "state", "ui", "i18n", "styles"].flatMap(files);
function cssImports(name: string): string[] {
  return [...source(name).matchAll(/\bimport\s+["']([^"']+\.css)["']/gu)].map(match => match[1]!);
}
function rule(styles: string, selector: string): string {
  const clean = styles.replace(/\/\*[\s\S]*?\*\//gu, "");
  const found = [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].filter(match =>
    match[1]!.split(",").some(value => value.trim() === selector));
  expect(found.length, selector).toBeGreaterThan(0);
  return found.map(match => match[2]!).join("\n");
}

describe("V2 shared renderer style system", () => {
  it("loads the layered foundation and tokens once, without importing legacy patch CSS", () => {
    expect(cssImports("app/main.tsx")).toEqual(["../styles/foundation.css", "../styles/tokens.css"]);
    expect(source("styles/foundation.css")).toMatch(/@layer\s+reset,\s*tokens,\s*base,\s*components,\s*shell,\s*pages\s*;/u);
    const styles = v2Files().filter(name => extname(name) === ".css");
    expect(styles).toContain("features/connections/connections.css");
    expect(styles).toContain("features/settings/settings.css");
    expect(styles).toContain("features/approvals/approvals.css");
    for (const name of v2Files().filter(name => /\.tsx?$/u.test(name))) {
      for (const imported of cssImports(name)) {
        const target = resolve(root, dirname(name), imported);
        expect(existsSync(target), name + " -> " + imported).toBe(true);
        expect(["tokens.css", "v2.css"]).not.toContain(relative(root, target).replaceAll("\\", "/"));
        expect(imported).not.toMatch(/(?:ui-refinement|restoration|polish)\.css$/u);
      }
    }
    for (const name of styles) {
      expect(source(name), name).not.toMatch(/@import\b/u);
      if (name === "app/startup.css") {
        // Fatal recovery must render before React, app tokens or a lazy stylesheet can load.
        expect(source(name)).toContain("background: Canvas");
        expect(source(name)).toContain("color: CanvasText");
        expect(source(name)).toContain("outline: 2px solid Highlight");
        expect(source(name)).not.toContain("var(--");
      } else expect(source(name), name).toMatch(/@layer\s+(?:tokens|reset|base|components|shell|pages)\b/u);
    }
  });

  it("uses the same semantic light/dark tokens across shell, controls, features and independent approvals", () => {
    const tokens = source("styles/tokens.css");
    const light = tokens.match(/:root\s*\{([^}]+)\}/u)?.[1] ?? "";
    const dark = tokens.match(/:root\[data-theme="dark"\]\s*\{([^}]+)\}/u)?.[1] ?? "";
    for (const name of ["bg-base", "bg-plane", "bg-raised", "bg-inset", "bg-field", "fg-primary", "fg-secondary",
      "fg-tertiary", "line", "line-control", "fill-hover", "ink", "fg-on-ink", "accent", "success-fg",
      "warning-fg", "danger-fg", "scrollbar-thumb"]) {
      expect(light, name + " light").toMatch(new RegExp("--" + name + "\\s*:"));
      expect(dark, name + " dark").toMatch(new RegExp("--" + name + "\\s*:"));
    }
    for (const name of v2Files().filter(path => path.endsWith(".css") && path !== "styles/tokens.css")) {
      expect(source(name), name).not.toMatch(/#[\da-f]{3,8}\b|\b(?:rgb|hsl)a?\(/iu);
    }
    expect(cssImports("approval.ts")).toEqual(["./styles/tokens.css", "./approval-window.css"]);
    const approval = source("approval.ts");
    expect(approval).not.toMatch(/from\s+["'](?:react|react-dom|\.\/app\/|\.\/state\/)/u);
    expect(source("approval-window.css")).not.toMatch(/var\(--risk-|border-block-start:\s*3px/u);
    for (const name of ["app/shell/shell.css", "features/approvals/approvals.css", "features/overview/overview.css"]) {
      expect(source(name), name).not.toMatch(/var\(--risk-|border-inline-start:\s*3px|box-shadow:\s*inset\s*3px/u);
    }
    for (const block of [light, dark]) {
      expect(block).toContain("--success-fg: var(--fg-secondary)");
      expect(block).toContain("--warning-fg: var(--fg-primary)");
      expect(block).toContain("--danger-fg: var(--fg-primary)");
      expect(block).toContain("--danger-solid: var(--ink)");
    }
    expect(source("ui/panels.css")).not.toMatch(/@keyframes sv-(?:live|pulse)|animation:\s*sv-(?:live|pulse)/u);
    expect(source("approval.html")).not.toMatch(/(?:href|src)="[^"]*(?:v2|tokens)\.css"/u);
  });

  it("keeps visible keyboard focus, reduced motion and thin hover/focus scrollbars in the actual foundation", () => {
    const foundation = source("styles/foundation.css");
    expect(rule(foundation, ":focus-visible")).toMatch(/outline:\s*2px\s+solid\s+var\(--accent\)/u);
    expect(source("ui/controls.css")).toContain("[data-focus-visible]");
    expect(foundation).toContain("prefers-reduced-motion: reduce");
    expect(foundation).toContain('[data-reduced-motion="true"]');
    expect(foundation).toContain("scroll-behavior: auto !important");
    const scrollbar = rule(foundation, "::-webkit-scrollbar");
    for (const dimension of ["width", "height"]) {
      const px = Number(scrollbar.match(new RegExp(dimension + ":\\s*(\\d+)px"))?.[1]);
      expect(px).toBeGreaterThan(0); expect(px).toBeLessThanOrEqual(8);
    }
    expect(rule(foundation, "::-webkit-scrollbar-thumb")).toMatch(/background:\s*transparent/u);
    expect(rule(foundation, ":hover::-webkit-scrollbar-thumb")).toContain("var(--scrollbar-thumb)");
    expect(rule(foundation, ":focus-within::-webkit-scrollbar-thumb")).toContain("var(--scrollbar-thumb)");
    expect(rule(foundation, "::-webkit-scrollbar-button")).toMatch(/display:\s*none/u);
  });

  it("retains separate bilingual receipt meanings instead of depending on obsolete delivery CSS class names", () => {
    const messages = source("features/tasks/messages.ts");
    const label = (key: string, locale: "en" | "zh-CN") => {
      const entry = messages.split("\n").find(line => line.includes('"' + key + '":')) ?? "";
      const pattern = locale === "en" ? /\ben:\s*"((?:[^"\\]|\\.)*)"/u : /"zh-CN":\s*"((?:[^"\\]|\\.)*)"/u;
      return entry.match(pattern)?.[1] ?? "";
    };
    for (const locale of ["en", "zh-CN"] as const) {
      const labels = ["tasks.receipt.saved", "tasks.receipt.acknowledged", "tasks.list.agent"].map(key => label(key, locale));
      expect(labels.every(value => value.length > 0)).toBe(true);
      expect(new Set(labels).size).toBe(3);
    }
    const delivery = source("features/tasks/domain/delivery.ts");
    expect(delivery).toContain("message.acknowledgedAt");
    expect(delivery).toContain('"agent-message"');
    expect(delivery).not.toMatch(/message\.(?:delivered|read|replyTo)\b/u);
    // Delivery behavior is exercised by tasks-domain; actual conversation rendering is a separate UI gate.
  });
});
