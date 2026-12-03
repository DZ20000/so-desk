import type { DatabaseSync } from "node:sqlite";
import { RuntimeError } from "@sovereign/runtime-core";

/** Add routing modes to the existing mailbox without rewriting messages or receipts. */
export function migrateCoordinationDeliveryMode(database: DatabaseSync, table: string): void {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly dflt_value: string | null;
  }>;
  for (const [name, fallback, values] of [
    ["delivery_mode", "pull", ["pull", "piggyback"]],
    ["recipient_address_mode", "task", ["task", "agent"]],
  ] as const) {
    const column = columns.find((entry) => entry.name === name);
    const allowed = values.map((value) => `'${value}'`).join(", ");
    if (column === undefined) {
      database.exec(`ALTER TABLE ${table} ADD COLUMN ${name} TEXT NOT NULL
        DEFAULT '${fallback}' CHECK (${name} IN (${allowed}))`);
    } else if (column.type !== "TEXT" || column.notnull !== 1 || column.dflt_value !== `'${fallback}'`) {
      throw new RuntimeError("POLICY_DENIED", `Coordination ${name.replaceAll("_", "-")} column has an incompatible schema.`, 409);
    }
    const malformed = database.prepare(`SELECT 1 FROM ${table}
      WHERE ${name} NOT IN (${allowed}) LIMIT 1`).get();
    if (malformed !== undefined) {
      throw new RuntimeError("POLICY_DENIED", `Coordination history contains an unsupported ${name.replaceAll("_", " ")}.`, 409);
    }
  }
  database.exec(`CREATE INDEX IF NOT EXISTS ${table}_piggyback_index
    ON ${table} (recipient_task_id, recipient_principal_id, delivery_mode, recipient_sequence)`);
}
