import type { DatabaseSync } from "node:sqlite";
import { TASK_SESSION_LEASE_TABLE } from "./task-session-leases.js";

/** Resolve only a unique current Task on this trusted transport. A shared
 * principal, a recent Task or a shared project is never a routing fallback. */
export function uniqueLiveTaskForSession(
  statements: Pick<DatabaseSync, "prepare">,
  principalId: string,
  sessionId: string,
  observedAt: string,
): string | null {
  const bindings = statements.prepare(`
    SELECT lease.task_id FROM ${TASK_SESSION_LEASE_TABLE} lease
    JOIN tasks task ON task.id = lease.task_id
    WHERE lease.principal_id = ? AND lease.session_id = ?
      AND lease.closed_at_unix_ms IS NULL AND lease.expires_at_unix_ms > ?
      AND lease.last_seen_at_unix_ms <= ?
      AND task.agent_id = lease.agent_id AND task.principal_id = lease.principal_id
      AND task.agent_name IS NOT NULL AND task.source <> 'inferred'
      AND task.status NOT IN ('succeeded', 'failed', 'cancelled')
    ORDER BY lease.task_id LIMIT 2
  `).all(principalId, sessionId, Date.parse(observedAt), Date.parse(observedAt)) as unknown as Array<{
    readonly task_id: string;
  }>;
  return bindings.length === 1 ? bindings[0]!.task_id : null;
}
