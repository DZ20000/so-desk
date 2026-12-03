import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { fixture } from "./task-registry-fixture.js";

const START = Date.parse("2026-09-02T10:00:00.000Z");
const PRINCIPAL = "business-recency-principal";
const iso = (offset: number) => new Date(START + offset).toISOString();
async function setup() {
  const f = await fixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  const task = f.registry.createTask({ title: "Business events", status: "running", agentId: "owner", agentName: "Owner" },
    PRINCIPAL, f.workspace, "agent", "owner-transport");
  return { ...f, task };
}

describe("task business event timestamps", () => {
  it("moves messages beyond an older tool timestamp without implying acknowledgement", async () => {
    const f = await setup();
    vi.setSystemTime(START + 1_000);
    const activity = f.registry.attachActivity({ principalId: PRINCIPAL, sessionId: "owner-transport", toolName: "files.read",
      category: "files", title: "Read fixture", projectRoot: f.workspace, startedAt: iso(1_000) });
    expect(activity.id).toBe(f.task.id);
    expect(activity.lastActivityAt).toBe(iso(1_000));
    vi.setSystemTime(START + 2_000);
    const user = f.registry.addUserMessage(f.task.id, "Please review");
    expect(user.task.lastActivityAt).toBe(iso(2_000));
    expect(user.task.updatedAt).toBe(iso(2_000));
    expect(user.task.lastActivityLabel).toBe("User message saved");
    vi.setSystemTime(START + 3_000);
    const agent = f.registry.addAgentMessage(f.task.id, "Progress note", "assistant", "owner", "Owner", PRINCIPAL, "owner-transport");
    expect(agent.task.lastActivityAt).toBe(iso(3_000));
    expect(agent.task.lastActivityLabel).toBe("Agent message saved");
    expect(agent.task.unreadUserMessageCount).toBe(1);
    expect(agent.messages.find((message) => message.role === "user")?.acknowledgedAt).toBeNull();
  });

  it("records plan, progress, details and completion changes while an identical update stays quiet", async () => {
    const f = await setup();
    const update = (patch: Parameters<typeof f.registry.updateTask>[0]) => f.registry.updateTask(patch, PRINCIPAL, "owner-transport");
    vi.setSystemTime(START + 1_000);
    const plan = update({ taskId: f.task.id, agentId: "owner", steps: [{ id: "step-1", title: "Inspect", status: "running", updatedAt: iso(1_000) }] });
    expect(plan.lastActivityLabel).toBe("Task plan updated");
    expect(plan.lastActivityAt).toBe(iso(1_000));
    vi.setSystemTime(START + 2_000);
    const progress = update({ taskId: f.task.id, agentId: "owner", progressCurrent: 1, progressTotal: 2 });
    expect(progress.lastActivityLabel).toBe("Task progress updated");
    expect(progress.lastActivityAt).toBe(iso(2_000));
    vi.setSystemTime(START + 3_000);
    const details = update({ taskId: f.task.id, agentId: "owner", summary: "Reviewed the fixture" });
    expect(details.lastActivityLabel).toBe("Task details updated");
    expect(details.lastActivityAt).toBe(iso(3_000));
    vi.setSystemTime(START + 4_000);
    const repeated = update({ taskId: f.task.id, agentId: "owner", summary: details.summary, steps: details.steps,
      progressCurrent: details.progress.current, progressTotal: details.progress.total });
    expect(repeated.updatedAt).toBe(details.updatedAt);
    expect(repeated.lastActivityAt).toBe(details.lastActivityAt);
    expect(repeated.messageCount).toBe(details.messageCount);
    vi.setSystemTime(START + 5_000);
    const finished = update({ taskId: f.task.id, agentId: "owner", status: "succeeded" });
    expect(finished.completedAt).toBe(iso(5_000));
    expect(finished.lastActivityAt).toBe(iso(5_000));
    expect(finished.lastActivityLabel).toBe("Task status: succeeded");
  });

  it("records an explicit ownership change once and keeps a repeated claim at its original business time", async () => {
    const f = await setup();
    vi.setSystemTime(START + 1_000);
    const unassigned = f.registry.unassignTask({ taskId: f.task.id, agentId: "owner" }, PRINCIPAL);
    expect(unassigned.lastActivityAt).toBe(iso(1_000));
    expect(unassigned.lastActivityLabel).toBe("Task Agent unassigned");
    vi.setSystemTime(START + 2_000);
    const input = { taskId: f.task.id, expectedCurrentAgentId: null, agentId: "successor", agentName: "Successor" };
    const claimed = f.registry.claimTask(input, PRINCIPAL, "successor-transport");
    expect(claimed.lastActivityAt).toBe(iso(2_000));
    expect(claimed.lastActivityLabel).toBe("Task ownership changed");
    vi.setSystemTime(START + 3_000);
    const repeated = f.registry.claimTask({ ...input, expectedCurrentAgentId: "successor" }, PRINCIPAL, "successor-transport");
    expect(repeated.updatedAt).toBe(claimed.updatedAt);
    expect(repeated.lastActivityAt).toBe(claimed.lastActivityAt);
    expect(repeated.messageCount).toBe(claimed.messageCount);
  });

  it("records an attachment-only send once and leaves timestamps, count and revision unchanged on exact replay", async () => {
    const f = await setup();
    const path = join(f.workspace, "reference.txt");
    await writeFile(path, "local reference");
    vi.setSystemTime(START + 1_000);
    const [ref] = await f.registry.attachmentStore().prepare(f.task.id, [path]);
    expect(f.registry.requiredTask(f.task.id).lastActivityAt).toBe(f.task.lastActivityAt);
    const input = { taskId: f.task.id, content: "", attachmentIds: [ref!.id], requestId: randomUUID() };
    vi.setSystemTime(START + 2_000);
    const saved = await f.registry.addUserMessageWithAttachments(input);
    expect(saved.task.lastActivityAt).toBe(iso(2_000));
    expect(saved.task.lastActivityLabel).toBe("User message saved");
    const revision = f.registry.snapshot().revision;
    vi.setSystemTime(START + 3_000);
    const replay = await f.registry.addUserMessageWithAttachments(input);
    expect(replay.task.updatedAt).toBe(saved.task.updatedAt);
    expect(replay.task.lastActivityAt).toBe(saved.task.lastActivityAt);
    expect(replay.task.messageCount).toBe(saved.task.messageCount);
    expect(f.registry.snapshot().revision).toBe(revision);
  });

  it("keeps a legacy task's fallback business timestamp unchanged on a receipt-only heartbeat", async () => {
    const f = await setup();
    vi.setSystemTime(START + 1_000);
    const message = f.registry.addUserMessage(f.task.id, "Saved earlier").messages.at(-1)!;
    const db = new DatabaseSync(f.databasePath);
    try { db.prepare("UPDATE tasks SET last_activity_at = NULL, last_activity_label = NULL WHERE id = ?").run(f.task.id); }
    finally { db.close(); }
    const before = f.registry.requiredTask(f.task.id);
    vi.setSystemTime(START + 2_000);
    const result = f.registry.heartbeat({ taskId: f.task.id, agentId: "owner", acknowledgeThroughSequence: message.sequence },
      PRINCIPAL, "owner-transport");
    expect(result.task.updatedAt).toBe(before.updatedAt);
    expect(result.task.lastActivityAt).toBeNull();
    expect(result.task.unreadUserMessageCount).toBe(0);
    expect(f.registry.detail(f.task.id).messages.find((entry) => entry.id === message.id)?.acknowledgedAt).toBe(iso(2_000));
  });
});
