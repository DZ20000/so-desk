import type { IpcMainInvokeEvent } from "electron";
import { describe, expect, it, vi } from "vitest";

import { IPC_CHANNELS } from "../src/shared.js";
import { registerTaskIpc } from "../src/task-ipc.js";
import {
  COORDINATION_TEST_TIMESTAMPS,
  coordinationMessage,
  coordinationPage,
} from "./task-coordination-test-fixture.js";

const { handle } = vi.hoisted(() => ({ handle: vi.fn() }));
vi.mock("electron", () => ({ ipcMain: { handle } }));

type Controller = Parameters<typeof registerTaskIpc>[0];
type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>;
const event = {} as IpcMainInvokeEvent;

function setup(scope?: (event: IpcMainInvokeEvent, taskId?: string | null) => void) {
  handle.mockClear();
  const controller = {
    taskWorkspaceSnapshot: vi.fn<Controller["taskWorkspaceSnapshot"]>(),
    organizeTasks: vi.fn<Controller["organizeTasks"]>(),
    taskDetail: vi.fn<Controller["taskDetail"]>(),
    taskCoordinationInbox: vi.fn<Controller["taskCoordinationInbox"]>()
      .mockResolvedValue(coordinationPage()),
    addTaskUserMessage: vi.fn<Controller["addTaskUserMessage"]>(),
    taskAttachmentCapabilities: vi.fn<Controller["taskAttachmentCapabilities"]>(),
    chooseTaskAttachments: vi.fn<Controller["chooseTaskAttachments"]>(),
    pasteTaskAttachments: vi.fn<Controller["pasteTaskAttachments"]>(),
    inspectTaskAttachments: vi.fn<Controller["inspectTaskAttachments"]>(),
    addTaskUserMessageWithAttachments: vi.fn<Controller["addTaskUserMessageWithAttachments"]>(),
  };
  const trusted = vi.fn<(event: IpcMainInvokeEvent) => void>();
  registerTaskIpc(controller, trusted, undefined, scope);
  const handlers = new Map(handle.mock.calls as [string, Handler][]);
  const inbox = handlers.get(IPC_CHANNELS.getTaskCoordinationInbox);
  if (inbox === undefined) throw new Error("Coordination IPC was not registered.");
  return { controller, trusted, handlers, inbox };
}

describe("read-only coordination Electron IPC", () => {
  it("forwards a bounded conversation cursor and rejects invalid cursors before delegation", async () => {
    const value = setup();
    const detail = value.handlers.get(IPC_CHANNELS.getTaskDetail)!;
    await detail(event, "task-1", 100, 201);
    expect(value.controller.taskDetail).toHaveBeenCalledWith("task-1", 100, 201);
    await detail(event, "task-1", 100, "opaque-history-cursor");
    expect(value.controller.taskDetail).toHaveBeenLastCalledWith("task-1", 100, "opaque-history-cursor");
    for (const cursor of [0, -1, 0.5, "", "x".repeat(2049), Number.MAX_SAFE_INTEGER + 1]) {
      await expect(detail(event, "task-1", 100, cursor)).rejects.toThrow();
    }
    expect(value.controller.taskDetail).toHaveBeenCalledTimes(2);
  });
  it("retains separate Task handlers and forwards only the bounded operator read", async () => {
    const value = setup();
    expect([...value.handlers.keys()]).toEqual([
      IPC_CHANNELS.getTaskAttachmentCapabilities,
      IPC_CHANNELS.chooseTaskAttachments,
      IPC_CHANNELS.pasteTaskAttachments,
      IPC_CHANNELS.previewTaskImage,
      IPC_CHANNELS.inspectTaskAttachments,
      IPC_CHANNELS.sendTaskUserMessageWithAttachments,
      IPC_CHANNELS.getTaskWorkspace,
      IPC_CHANNELS.organizeTasks,
      IPC_CHANNELS.getTaskDetail,
      IPC_CHANNELS.getTaskCoordinationInbox,
      IPC_CHANNELS.sendTaskUserMessage,
    ]);
    await expect(value.inbox(event, "recipient-task")).resolves.toEqual(coordinationPage());
    expect(value.trusted).toHaveBeenCalledWith(event);
    expect(value.controller.taskCoordinationInbox).toHaveBeenCalledWith("recipient-task", undefined, 50);
    await value.inbox(event, "recipient-task", 23, 10);
    expect(value.controller.taskCoordinationInbox).toHaveBeenLastCalledWith("recipient-task", 23, 10);
    expect(value.controller.taskDetail).not.toHaveBeenCalled();
    expect(value.controller.addTaskUserMessage).not.toHaveBeenCalled();
  });

  it("preserves a complete historical delivery envelope without reinterpretation", async () => {
    const value = setup();
    const acknowledged = coordinationMessage("recipient-task", "acknowledged");
    const historical = coordinationPage("recipient-task", {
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
    value.controller.taskCoordinationInbox.mockResolvedValueOnce(historical);

    await expect(value.inbox(event, "recipient-task")).resolves.toEqual(
      historical,
    );
    expect(value.controller.taskCoordinationInbox).toHaveBeenCalledOnce();
    expect(value.controller.taskDetail).not.toHaveBeenCalled();
  });

  it("rejects an untrusted sender before invoking any controller operation", async () => {
    const value = setup();
    value.trusted.mockImplementation(() => { throw new Error("Untrusted renderer"); });
    await expect(value.inbox(event, "recipient-task")).rejects.toThrow("Untrusted renderer");
    expect(value.controller.taskCoordinationInbox).not.toHaveBeenCalled();
    expect(value.controller.addTaskUserMessage).not.toHaveBeenCalled();
  });

  it.each([
    ["", undefined, 50],
    ["x".repeat(129), undefined, 50],
    [null, undefined, 50],
    ["recipient-task", 0, 50],
    ["recipient-task", -1, 50],
    ["recipient-task", 0.5, 50],
    ["recipient-task", "2", 50],
    ["recipient-task", Number.MAX_SAFE_INTEGER + 1, 50],
    ["recipient-task", undefined, 0],
    ["recipient-task", undefined, 101],
    ["recipient-task", undefined, 1.5],
    ["recipient-task", undefined, "50"],
  ])("rejects malformed task/cursor/limit without delegation (%s, %s, %s)", async (id, before, limit) => {
    const value = setup();
    await expect(value.inbox(event, id, before, limit)).rejects.toThrow();
    expect(value.trusted).toHaveBeenCalledOnce();
    expect(value.controller.taskCoordinationInbox).not.toHaveBeenCalled();
  });

  it("propagates inbox failure instead of falling back to the Task conversation", async () => {
    const value = setup();
    value.controller.taskCoordinationInbox.mockRejectedValueOnce(new Error("Read unavailable"));
    await expect(value.inbox(event, "recipient-task")).rejects.toThrow("Read unavailable");
    expect(value.controller.taskDetail).not.toHaveBeenCalled();
    expect(value.controller.addTaskUserMessage).not.toHaveBeenCalled();
  });
});

describe("task attachment Electron IPC", () => {
  const input = { taskId: "task-1", content: "", attachmentIds: ["11111111-1111-4111-8111-111111111111"], requestId: "22222222-2222-4222-8222-222222222222" };
  it("authorizes every new attachment operation before any controller action", async () => {
    const value = setup();
    value.trusted.mockImplementation(() => { throw new Error("Untrusted renderer"); });
    for (const channel of [IPC_CHANNELS.getTaskAttachmentCapabilities, IPC_CHANNELS.chooseTaskAttachments,
      IPC_CHANNELS.pasteTaskAttachments, IPC_CHANNELS.inspectTaskAttachments, IPC_CHANNELS.sendTaskUserMessageWithAttachments]) {
      await expect(value.handlers.get(channel)!(event, input)).rejects.toThrow("Untrusted renderer");
    }
    for (const method of Object.values(value.controller)) expect(method).not.toHaveBeenCalled();
  });
  it("preserves the immutable attachment send identity and never falls back to text after rejection", async () => {
    const value = setup();
    value.controller.addTaskUserMessageWithAttachments.mockRejectedValueOnce(new Error("Unknown attachment method"));
    await expect(value.handlers.get(IPC_CHANNELS.sendTaskUserMessageWithAttachments)!(event, input)).rejects.toThrow("Unknown attachment method");
    expect(value.controller.addTaskUserMessageWithAttachments).toHaveBeenCalledExactlyOnceWith(input);
    expect(value.controller.addTaskUserMessage).not.toHaveBeenCalled();
  });
  it("rejects raw paths, duplicate ids and invalid request identities before sending", async () => {
    const value = setup(), send = value.handlers.get(IPC_CHANNELS.sendTaskUserMessageWithAttachments)!;
    for (const invalid of [
      { ...input, attachmentIds: ["C:\\private\\image.png"] },
      { ...input, attachmentIds: [input.attachmentIds[0], input.attachmentIds[0]] },
      { ...input, requestId: "" }, { ...input, attachmentIds: [], content: "" },
    ]) await expect(send(event, invalid)).rejects.toThrow();
    expect(value.controller.addTaskUserMessageWithAttachments).not.toHaveBeenCalled();
    expect(value.controller.addTaskUserMessage).not.toHaveBeenCalled();
  });
});

describe("task organization Electron IPC", () => {
  it("keeps project organization behind the workbench sender scope", async () => {
    const scope = vi.fn(() => { throw new Error("Task window cannot organize projects"); });
    const value = setup(scope);
    const input = { mode: "preview", operation: "archive", projectId: "project-a" };
    await expect(value.handlers.get(IPC_CHANNELS.organizeTasks)!(event, input)).rejects.toThrow("Task window cannot organize projects");
    expect(scope).toHaveBeenCalledExactlyOnceWith(event);
    expect(value.controller.organizeTasks).not.toHaveBeenCalled();
    value.trusted.mockImplementation(() => { throw new Error("Untrusted renderer"); });
    await expect(value.handlers.get(IPC_CHANNELS.organizeTasks)!(event, input)).rejects.toThrow("Untrusted renderer");
    expect(scope).toHaveBeenCalledOnce();
  });
  it("forwards an explicit organization selection and archived history beyond offset 500", async () => {
    const scope = vi.fn(), value = setup(scope);
    const input = { mode: "apply", operation: "restore", projectId: "project-a",
      tasks: [{ taskId: "task-a", expectedUpdatedAt: "2026-11-26T00:00:00.000Z" }] };
    await value.handlers.get(IPC_CHANNELS.organizeTasks)!(event, input);
    expect(value.controller.organizeTasks).toHaveBeenCalledExactlyOnceWith(input);
    await value.handlers.get(IPC_CHANNELS.getTaskWorkspace)!(event, 600, 100, "archived");
    expect(value.controller.taskWorkspaceSnapshot).toHaveBeenCalledExactlyOnceWith(600, 100, "archived", undefined);
    expect(scope).toHaveBeenCalledTimes(2);
    const search = { query: "GPU 功耗异常", searchMode: "related" as const };
    await value.handlers.get(IPC_CHANNELS.getTaskWorkspace)!(event, 0, 50, "all", search);
    expect(value.controller.taskWorkspaceSnapshot).toHaveBeenLastCalledWith(0, 50, "all", search);
  });
});
