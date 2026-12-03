import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const root = resolve(process.cwd(), "apps/desktop/src/renderer");
const source = (name: string) => readFileSync(resolve(root, name), "utf8");
function rule(styles: string, selector: string): string {
  const clean = styles.replace(/\/\*[\s\S]*?\*\//gu, "");
  const found = [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].filter(match =>
    match[1]!.split(",").some(value => value.trim() === selector));
  expect(found.length, selector).toBeGreaterThan(0);
  return found.map(match => match[2]!).join("\n");
}
function token(block: string, name: string): string {
  const value = block.match(new RegExp("--" + name + "\\s*:\\s*([^;]+);"))?.[1]?.trim();
  expect(value, name).toBeDefined(); return value!;
}
type Color = readonly [number, number, number];
function color(value: string, background: Color = [0, 0, 0]): Color {
  if (/^#[\da-f]{6}$/iu.test(value)) return [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16) / 255) as unknown as Color;
  const match = value.match(/^rgb\((\d+)\s+(\d+)\s+(\d+)\s*\/\s*([\d.]+)\)$/u);
  if (match === null) throw new Error("Unsupported color token: " + value);
  const alpha = Number(match[4]);
  return [1, 2, 3].map((i, channel) => Number(match[i]) / 255 * alpha + background[channel]! * (1 - alpha)) as unknown as Color;
}
function contrast(a: Color, b: Color): number {
  const luminance = (rgb: Color) => rgb.map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    .reduce((sum, channel, i) => sum + channel * [0.2126, 0.7152, 0.0722][i]!, 0);
  const x = luminance(a); const y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

describe("V2 React layout foundation", () => {
  it("keeps four main destinations and five developer destinations in one real disclosure", () => {
    const sidebar = source("app/shell/Sidebar.tsx");
    expect([...sidebar.matchAll(/\bnav\("([^"]+)"/gu)].map(match => match[1])).toEqual(["overview", "tasks", "approvals", "settings"]);
    const tools = sidebar.match(/const TOOLS\b[\s\S]*?=\s*\[([\s\S]*?)\];/u)?.[1] ?? "";
    expect([...tools.matchAll(/\["([^"]+)",\s*"[^"]+"\]/gu)].map(match => match[1])).toEqual(["terminal", "python", "browser", "computer", "workflows"]);
    expect(sidebar.match(/<Disclosure\b/gu)).toHaveLength(1);
    expect(sidebar).toContain('triggerTestId="nav-developer-toggle"');
    expect(sidebar).toContain('useFeatureState("shell:developer-open", isTool)');
    const disclosure = source("ui/Disclosure.tsx");
    expect(disclosure).toContain("AriaDisclosure");
    expect(disclosure).toContain("DisclosurePanel");
    expect(disclosure).toContain("props.defaultExpanded === true");
    expect(disclosure).not.toMatch(/<details\b/u);
  });

  it("bounds sidebar/rail widths and keeps bilingual navigation and drawer titles on one line", () => {
    const tokens = source("styles/tokens.css");
    const sidebar = Number(token(tokens, "sidebar-w").replace("px", ""));
    const rail = Number(token(tokens, "rail-w").replace("px", ""));
    expect(sidebar).toBeGreaterThanOrEqual(200); expect(sidebar).toBeLessThanOrEqual(280);
    expect(rail).toBeGreaterThanOrEqual(40); expect(rail).toBeLessThanOrEqual(72);
    expect(source("app/shell/shell.css")).toContain("var(--sidebar-w)");
    const truncate = rule(source("styles/foundation.css"), ".sv-truncate");
    for (const declaration of ["min-width: 0", "text-overflow: ellipsis", "white-space: nowrap"]) expect(truncate).toContain(declaration);
    expect(source("app/shell/Sidebar.tsx")).toContain('className="shell-nav-label sv-truncate"');
    const heading = rule(source("ui/panels.css"), ".sv-drawer-title");
    expect(heading).toContain("min-width: 0"); expect(heading).toContain("text-overflow: ellipsis"); expect(heading).toContain("white-space: nowrap");
  });

  it("uses one retained Overview for Full/Simple and makes hidden pages inert", () => {
    const routes = source("app/shell/RouteHost.tsx");
    expect(routes.match(/<OverviewPage\b/gu)).toHaveLength(1);
    const overviewRoute = routes.match(/case\s+"overview":\s*return\s+(<OverviewPage\b[^>]*\/>)/u)?.[1] ?? "";
    expect(overviewRoute).toContain("mode={mode}");
    expect(overviewRoute).toContain("active={active}");
    const hosts = routes.match(/<PageHost\b[^>]*\/>/gu) ?? [];
    expect(hosts).toHaveLength(1);
    expect(hosts[0]).toContain("key={id}");
    expect(hosts[0]).toContain("mode={mode}");
    expect(routes).toContain("visited.has(id)");
    const hiddenHost = routes.match(/<div\b[^>]*className="shell-route"[^>]*>/u)?.[0] ?? "";
    expect(hiddenHost).toContain("hidden={!active}");
    expect(hiddenHost).toContain("inert={!active}");
    expect(routes).toContain("renderPage(last.current, active, mode)");
    const overview = source("features/overview/index.tsx");
    const styles = source("features/overview/overview.css");
    expect(overview).toContain('mode = "full"');
    expect(overview).toContain("data-mode={mode}");
    expect(overview).toContain("aria-hidden={!active || undefined}");
    expect(overview).toContain("{active && <>");
    expect(overview + styles).not.toContain("simple-overview");
    expect(rule(styles, ".overview-page")).toContain("container: overview / inline-size");
    expect(styles).toMatch(/@container\s+overview\s*\(max-width:\s*[\d.]+px\)/u);
    expect(source("app/shell/Shell.tsx")).toContain('mode === "full" ? <Sidebar');
  });

  it("keeps dark primary and secondary actions visibly distinct and readable through semantic tokens", () => {
    const dark = source("styles/tokens.css").match(/:root\[data-theme="dark"\]\s*\{([^}]+)\}/u)?.[1] ?? "";
    const plane = color(token(dark, "bg-plane"));
    const primary = color(token(dark, "ink"));
    const primaryText = color(token(dark, "fg-on-ink"));
    const secondary = color(token(dark, "fill-secondary"), plane);
    const secondaryText = color(token(dark, "fg-primary"));
    expect(contrast(primary, primaryText)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(secondary, secondaryText)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(primary, secondary)).toBeGreaterThanOrEqual(3);
    const controls = source("ui/controls.css");
    const base = rule(controls, ".sv-button");
    expect(base).toContain("background: var(--fill-secondary)");
    expect(base).toContain("color: var(--fg-primary)");
    const dominant = rule(controls, '.sv-button[data-variant="primary"]');
    expect(dominant).toContain("background: var(--ink)");
    expect(dominant).toContain("color: var(--fg-on-ink)");
    expect(rule(controls, '.sv-button[data-hovered]')).toContain("var(--fill-secondary-hover)");
  });
});
