import { spawn, type ChildProcess } from "node:child_process";
import type { SpawnConnector, TerminateConnector } from "@sovereign/control-plane";
import { MaintenanceError } from "@sovereign/update-core";

function exited(child: ChildProcess): boolean { return child.exitCode !== null || child.signalCode !== null; }
function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (exited(child)) return Promise.resolve(true);
  return new Promise(resolveExit => {
    const finish = (value: boolean) => { clearTimeout(timer); child.off("exit", onExit); resolveExit(value); };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(exited(child)), timeoutMs);
    child.once("exit", onExit);
    if (exited(child)) finish(true);
  });
}
/**
 * The maintenance host retains the actual child objects it creates.
 * It never uses taskkill /pid /t or a process found by name to release ownership.
 */
export class MaintenanceConnectorOwner {
  readonly #known = new WeakSet<ChildProcess>();
  readonly #live = new Set<ChildProcess>();
  readonly spawnConnector: SpawnConnector = (executable, args, options) => {
    const child = spawn(executable, [...args], options);
    this.#known.add(child); this.#live.add(child);
    child.once("exit", () => this.#live.delete(child));
    child.once("error", () => { if (child.pid === undefined) this.#live.delete(child); });
    return child;
  };
  readonly terminateConnector: TerminateConnector = async child => {
    if (!this.#known.has(child)) throw new MaintenanceError("CONNECTOR_OWNER_MISMATCH", "Only the maintenance host's own connector child can be stopped.");
    if (exited(child)) { this.#live.delete(child); return; }
    child.kill("SIGTERM");
    if (!await waitForExit(child, 5_000)) {
      child.kill("SIGKILL");
      if (!await waitForExit(child, 2_000)) throw new MaintenanceError("CONNECTOR_EXIT_UNCONFIRMED", "The owned maintenance connector has not exited; connection ownership is retained.");
    }
    this.#live.delete(child);
  };
  assertStopped(): void {
    for (const child of this.#live) if (exited(child)) this.#live.delete(child);
    if (this.#live.size > 0) throw new MaintenanceError("CONNECTOR_EXIT_UNCONFIRMED", "A maintenance connector child still owns an unconfirmed process.");
  }
}
