import type { DesktopTaskListItem } from "../../../shared.js";

/** Agent heartbeat is the bound session's last observed activity, including real tool calls.
 * Generic task activity/updatedAt also includes operator events and must not drive this clock. */
export function sidebarAgentActivityAt(task: Pick<DesktopTaskListItem, "agent" | "latestReport">): string | null {
  const heartbeat = task.agent.id?.trim() ? task.agent.lastHeartbeatAt : null;
  let latest: string | null = null;
  for (const value of [heartbeat, task.latestReport?.createdAt]) {
    if (value && Number.isFinite(Date.parse(value)) && (latest === null || Date.parse(value) > Date.parse(latest))) latest = value;
  }
  return latest;
}
