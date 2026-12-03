import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskCoordinationOperatorInbox } from "@sovereign/control-plane-contract";
import {
  COORDINATION_TEST_TIMESTAMPS,
  coordinationMessage,
  coordinationPage,
} from "../../desktop/test/task-coordination-test-fixture.js";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  window: { label: "main" },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => mocks.window }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

const acknowledged = coordinationMessage("task-1", "acknowledged");
const page: TaskCoordinationOperatorInbox = coordinationPage("task-1", {
  ...acknowledged,
  expiresAt: COORDINATION_TEST_TIMESTAMPS.expired,
  expiredAt: COORDINATION_TEST_TIMESTAMPS.expired,
  recipient: {
    ...acknowledged.recipient,
    taskStatus: "succeeded",
    ownershipCurrent: false,
    principalCurrent: false,
  },
});

beforeEach(() => {
  vi.resetModules();
  mocks.invoke.mockReset();
  mocks.window.label = "main";
});

describe("canonical coordination Tauri bridge", () => {
  it("passes operator conversation registration through the existing authenticated control method", async () => {
    const { createTauriSovereignApi } = await import("../src/bridge.js");
    const input = { taskId: "task-1", relatedConversation: { kind: "chatgpt", url: "https://chatgpt.com/c/01234567-89ab-cdef-0123-456789abcdef", title: "Verified conversation" } };
    await createTauriSovereignApi().invokeTool("tasks.related.register", input);
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("control_call", { method: "tool.invoke", params: { toolName: "tasks.related.register", input } });
  });
  it("reads summary originals through the installed tasks.get control method", async () => {
    const { createTauriSovereignApi } = await import("../src/bridge.js");
    const input = { taskId: "task-1", summaryId: "summary-1", afterSequence: 20, messageLimit: 100 };
    await createTauriSovereignApi().invokeTool("tasks.get", input);
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("control_call", { method: "tasks.get", params: input });
  });
  it("preserves the optional ordinary conversation cursor", async () => {
    const { createTauriSovereignApi } = await import("../src/bridge.js");
    await createTauriSovereignApi().getTaskDetail("task-1", 100, 301);
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("control_call", {
      method: "tasks.get",
      params: { taskId: "task-1", messageLimit: 100, beforeSequence: 301 },
    });
  });
  it.each([
    ["main", "control_call"],
    ["renderer-preflight-test", "renderer_preflight_control_call"],
  ])("reads through the correct control boundary for %s", async (label, command) => {
    mocks.window.label = label;
    mocks.invoke.mockResolvedValueOnce(page);
    const { createTauriSovereignApi } = await import("../src/bridge.js");
    const api = createTauriSovereignApi();
    await expect(api.getTaskCoordinationInbox("task-1")).resolves.toBe(page);
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith(command, {
      method: "tasks.coordination.operator-inbox",
      params: { taskId: "task-1", limit: 50 },
    });
  });

  it("preserves the backwards cursor and returns both counts unchanged", async () => {
    mocks.invoke.mockResolvedValueOnce(page);
    const { createTauriSovereignApi } = await import("../src/bridge.js");
    await expect(createTauriSovereignApi().getTaskCoordinationInbox("task-1", 27, 12))
      .resolves.toEqual(page);
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("control_call", {
      method: "tasks.coordination.operator-inbox",
      params: { taskId: "task-1", beforeSequence: 27, limit: 12 },
    });
  });

  it("does not substitute an Agent mailbox or Task-conversation call after failure", async () => {
    mocks.invoke.mockRejectedValueOnce(new Error("Operator inbox unavailable"));
    const { createTauriSovereignApi } = await import("../src/bridge.js");
    await expect(createTauriSovereignApi().getTaskCoordinationInbox("task-1"))
      .rejects.toThrow("Operator inbox unavailable");
    expect(mocks.invoke).toHaveBeenCalledOnce();
  });
});

describe("versioned task attachment Tauri bridge", () => {
  it("uses distinct capabilities, selection, inspection and attachment-send methods", async () => {
    const { createTauriSovereignApi } = await import("../src/bridge.js");
    const api = createTauriSovereignApi(), ids = ["11111111-1111-4111-8111-111111111111"];
    const input = { taskId: "task-1", content: "image", attachmentIds: ids, requestId: "22222222-2222-4222-8222-222222222222" };
    await api.getTaskAttachmentCapabilities!();
    await api.chooseTaskAttachments!("task-1");
    await api.pasteTaskAttachments!("task-1");
    await api.inspectTaskAttachments!("task-1", ids);
    await api.sendTaskUserMessageWithAttachments!(input);
    expect(mocks.invoke.mock.calls).toEqual([
      ["control_call", { method: "tasks.attachments.capabilities", params: {} }],
      ["control_call", { method: "tasks.attachments.choose", params: { taskId: "task-1" } }],
      ["control_call", { method: "tasks.attachments.paste", params: { taskId: "task-1" } }],
      ["control_call", { method: "tasks.attachments.inspect", params: { taskId: "task-1", attachmentIds: ids } }],
      ["control_call", { method: "tasks.message.user.with-attachments", params: input }],
    ]);
  });
  it("propagates an older host rejection without a text send or retry", async () => {
    mocks.invoke.mockRejectedValueOnce(new Error("Unknown method"));
    const { createTauriSovereignApi } = await import("../src/bridge.js");
    await expect(createTauriSovereignApi().sendTaskUserMessageWithAttachments!({
      taskId: "task-1", content: "", attachmentIds: ["11111111-1111-4111-8111-111111111111"],
      requestId: "22222222-2222-4222-8222-222222222222",
    })).rejects.toThrow("Unknown method");
    expect(mocks.invoke).toHaveBeenCalledOnce();
    expect(mocks.invoke.mock.calls[0]?.[1].method).toBe("tasks.message.user.with-attachments");
  });
});
