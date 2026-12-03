import type { DesktopBrowserElement, DesktopComputerObservation, DesktopRunState } from "../../../shared.js";

export type InputProblem = "emptySource" | "timeoutRange" | "artifactPath" | "artifactLimit" | "domainInvalid"
  | "domainCount" | "terminalSize" | "workflowJson" | "workflowCount" | "workflowStep" | "labelRequired"
  | "urlInvalid" | "coordinateInvalid";
export class DeveloperInputError extends Error {
  constructor(readonly problem: InputProblem, readonly values: Readonly<Record<string, string | number>> = {}) {
    super(problem); this.name = "DeveloperInputError";
  }
}
export const runActive = (state: DesktopRunState): boolean => state === "queued" || state === "running";
export function integerRange(value: string, min: number, max: number, problem: InputProblem): number {
  const n = Number(value);
  if (!value.trim() || !Number.isInteger(n) || n < min || n > max) throw new DeveloperInputError(problem, { min, max });
  return n;
}
export function terminalSize(columns: string, rows: string): { columns: number; rows: number } {
  return { columns: integerRange(columns, 20, 500, "terminalSize"), rows: integerRange(rows, 5, 200, "terminalSize") };
}
export function parseArtifactPaths(source: string): readonly string[] {
  const paths = [...new Set(source.split(/[,\n]/u).map(p => p.trim()).filter(Boolean))];
  if (paths.length > 64) throw new DeveloperInputError("artifactLimit");
  for (const p of paths) if (p.length > 4096 || p.includes(":") || /^[\\/]/u.test(p) || p.split(/[\\/]/u).includes(".."))
    throw new DeveloperInputError("artifactPath");
  return paths;
}
export function pythonInput(code: string, cwd: string, timeout: string, artifacts: string): Readonly<Record<string, unknown>> {
  if (!code.trim()) throw new DeveloperInputError("emptySource");
  return { mode: "code", code, cwd: cwd.trim(), timeoutMs: integerRange(timeout, 1, 900, "timeoutRange") * 1000,
    artifactPaths: parseArtifactPaths(artifacts) };
}
export function parseDomains(source: string): readonly string[] {
  const domains = [...new Set(source.split(/[,\n]/u).map(s => s.trim().toLowerCase()).filter(Boolean))];
  if (domains.length < 1 || domains.length > 64) throw new DeveloperInputError("domainCount");
  for (const domain of domains) {
    if (domain.length > 253 || !/^(?:localhost|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)$/u.test(domain)
      || (/^\d+(?:\.\d+){3}$/u.test(domain) && !domain.split(".").every(p => Number(p) <= 255)))
      throw new DeveloperInputError("domainInvalid");
  }
  return domains;
}
export function navigationUrl(source: string): string {
  try { const u = new URL(source.trim()); if (!["http:", "https:"].includes(u.protocol) || u.username || u.password) throw new Error(); return u.href; }
  catch { throw new DeveloperInputError("urlInvalid"); }
}
export function canTypeElement(element: DesktopBrowserElement | undefined): boolean {
  return element !== undefined && element.editable && !element.disabled && !element.sensitive;
}
export interface ComputerTarget { readonly x: number; readonly y: number; readonly relativeX: number; readonly relativeY: number }
export function coordinateTarget(screen: DesktopComputerObservation["virtualScreen"], x: number, y: number): ComputerTarget {
  if (!Number.isInteger(x) || !Number.isInteger(y) || screen.width <= 0 || screen.height <= 0
      || x < screen.x || y < screen.y || x >= screen.x + screen.width || y >= screen.y + screen.height)
    throw new DeveloperInputError("coordinateInvalid");
  return { x, y, relativeX: (x - screen.x) / screen.width, relativeY: (y - screen.y) / screen.height };
}
export function previewTarget(screen: DesktopComputerObservation["virtualScreen"], xRatio: number, yRatio: number): ComputerTarget {
  const clamp = (n: number) => Math.max(0, Math.min(0.999999, n));
  return coordinateTarget(screen, screen.x + Math.floor(clamp(xRatio) * screen.width), screen.y + Math.floor(clamp(yRatio) * screen.height));
}
export function serializeResult(value: unknown): string { try { return JSON.stringify(value, null, 2) ?? String(value); } catch { return String(value); } }
