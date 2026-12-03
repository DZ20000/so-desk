import { describe, expect, it } from "vitest";
import { taskConversationFacts, taskMessageDelivery } from "../../../src/renderer/features/tasks/domain/index.js";
import { detail, message } from "./fixtures.js";

describe("Task persistence, acknowledgement and actual Agent body are separate facts", () => {
  it("does not infer acknowledgement from presence, persistence or a later Agent message", () => {
    const user = message("a", 1, "instruction");
    const assistant = message("a", 2, "Agent body", { role: "assistant", agentId: "test-agent", agentName: "Test agent" });
    const facts = taskConversationFacts(detail("a", [user, assistant]));
    expect(taskMessageDelivery(user)).toBe("saved");
    expect(taskMessageDelivery(assistant)).toBe("agent-message");
    expect(facts.latestUserDelivery).toBe("saved");
    expect(facts.agentPresence).toBe("online");
    expect(facts.agentMessageAfterLatestUser).toEqual(assistant);
    expect(facts).not.toHaveProperty("replyTo");
  });
  it("represents an acknowledgement without inventing a reply or read proof", () => {
    const acknowledged = message("a", 1, "instruction", { acknowledgedAt: "2026-01-01T00:00:05.000Z" });
    const facts = taskConversationFacts(detail("a", [acknowledged]));
    expect(taskMessageDelivery(acknowledged)).toBe("acknowledged");
    expect(facts.latestUserDelivery).toBe("acknowledged");
    expect(facts.latestAgentMessage).toBeNull();
    expect(facts.agentMessageAfterLatestUser).toBeNull();
    expect(facts).not.toHaveProperty("readAt");
  });
  it.each(["succeeded", "cancelled"] as const)("keeps %s as primary status when a user follow-up is saved", status => {
    const value = detail("a", [message("a", 1, "follow-up")], status);
    const before = structuredClone(value);
    expect(taskConversationFacts(value).primaryStatus).toBe(status);
    expect(taskConversationFacts(value).latestUserDelivery).toBe("saved");
    expect(value).toEqual(before);
  });
  it("uses real heartbeat validity and keeps system messages separate from Agent messages", () => {
    const system = message("a", 1, "System note", { role: "system" });
    const value = detail("a", [system]);
    const facts = taskConversationFacts({ ...value, task: { ...value.task, agent: { ...value.task.agent, lastHeartbeatAt: null } } });
    expect(facts.agentPresence).toBe("unknown");
    expect(facts.latestAgentMessage).toBeNull();
    expect(facts.latestUserDelivery).toBe("none");
    expect(taskMessageDelivery(system)).toBe("system-message");
  });
});
