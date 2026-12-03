import type { DesktopDirectToolName } from "@sovereign/control-plane-contract";

const DIRECT_TOOL_NAMES = new Set<DesktopDirectToolName>([
  "terminal.session.list",
  "terminal.session.read",
  "terminal.session.create",
  "terminal.session.write",
  "terminal.session.resize",
  "terminal.session.close",
  "python.capabilities",
  "python.start",
  "browser.capabilities",
  "browser.session.list",
  "browser.session.create",
  "browser.navigate",
  "browser.observe",
  "browser.click",
  "browser.type",
  "browser.evaluate",
  "browser.session.close",
  "workflow.templates",
  "workflow.start",
  "computer.capabilities",
  "computer.observe",
  "computer.action",
]);

export function isDesktopDirectToolName(
  value: string,
): value is DesktopDirectToolName {
  return DIRECT_TOOL_NAMES.has(value as DesktopDirectToolName);
}
