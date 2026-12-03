import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { RuntimeError } from "@sovereign/runtime-core";
import { TASK_EVENT_CONDITIONS, type TaskEventCondition } from "@sovereign/control-plane-contract";

export const DEFAULT_TASK_EVENT_CONDITIONS: readonly TaskEventCondition[] = ["messages", "status", "progress"];
export function taskEventConditions(input?: readonly TaskEventCondition[]): readonly TaskEventCondition[] {
  const values = input ?? DEFAULT_TASK_EVENT_CONDITIONS;
  if (!Array.isArray(values) || values.length < 1 || values.length > TASK_EVENT_CONDITIONS.length ||
      new Set(values).size !== values.length || values.some(value => !TASK_EVENT_CONDITIONS.includes(value))) {
    throw new RuntimeError("INVALID_INPUT", "Task event conditions are invalid.", 400);
  }
  return TASK_EVENT_CONDITIONS.filter(value => values.includes(value));
}
export interface TaskEventCursor {
  readonly epoch: string;
  readonly generation: string;
  readonly taskId: string;
  readonly principal: string;
  readonly conditions: readonly TaskEventCondition[];
  readonly versions: readonly number[];
}
export class TaskEventCursors {
  readonly epoch = randomUUID();
  readonly #key = randomBytes(32);
  principal(value: string): string { return createHash("sha256").update(value).digest("hex"); }
  encode(value: Omit<TaskEventCursor, "epoch">): string {
    const payload = Buffer.from(JSON.stringify({ ...value, epoch: this.epoch }), "utf8").toString("base64url");
    return "te1." + payload + "." + createHmac("sha256", this.#key).update(payload).digest("base64url");
  }
  decode(value: string, taskId: string, principalId: string, conditions: readonly TaskEventCondition[]): TaskEventCursor {
    const invalid = (): never => { throw new RuntimeError("INVALID_INPUT", "Task event cursor is invalid or belongs to another request.", 400); };
    if (typeof value !== "string" || value.length > 2_048) return invalid();
    const parts = /^te1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/u.exec(value);
    if (parts === null) return invalid();
    let parsed: TaskEventCursor;
    try { parsed = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as TaskEventCursor; }
    catch { return invalid(); }
    const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
    if (!parsed || !uuid.test(parsed.epoch) || !uuid.test(parsed.generation) ||
        parsed.taskId !== taskId || parsed.principal !== this.principal(principalId) ||
        JSON.stringify(parsed.conditions) !== JSON.stringify(conditions) || !Array.isArray(parsed.versions) ||
        parsed.versions.length !== conditions.length || parsed.versions.some(version => !Number.isSafeInteger(version) || version < 0)) return invalid();
    // A previous service key cannot be verified. It may only request an authorized
    // fresh snapshot, never continue waiting against its previous version vector.
    if (parsed.epoch === this.epoch) {
      const expected = createHmac("sha256", this.#key).update(parts[1]!).digest();
      const actual = Buffer.from(parts[2]!, "base64url");
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return invalid();
    }
    return parsed;
  }
}
