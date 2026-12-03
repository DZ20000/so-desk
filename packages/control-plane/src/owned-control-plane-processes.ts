import type { ControlPlaneOwnedProcess } from "./controller-options.js";

export function ownedControlPlaneProcesses(tunnelProcessId: number | null,
  runtimeProcesses: readonly ControlPlaneOwnedProcess[]): readonly ControlPlaneOwnedProcess[] {
  return [
    ...(tunnelProcessId === null ? [] : [{ processId: tunnelProcessId, role: "tunnel" as const, label: "Secure MCP Tunnel" }]),
    ...runtimeProcesses,
  ].filter((entry, index, entries) => entries.findIndex(candidate => candidate.processId === entry.processId) === index);
}
