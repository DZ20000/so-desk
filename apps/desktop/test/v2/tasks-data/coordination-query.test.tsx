// @vitest-environment jsdom
import "./environment.js";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { TaskCoordinationOperatorInbox } from "../../../src/shared.js";
import { useTaskCoordination } from "../../../src/renderer/features/tasks/queries.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { QueryWrapper, setupTaskApi, writeCalls } from "./harness.js";

afterEach(() => { cleanup(); queryClient.clear(); });
function inbox(taskId: string): TaskCoordinationOperatorInbox {
  return { schemaVersion: "scr.task-coordination-operator-inbox/v1", taskId, generatedAt: new Date().toISOString(), messages: [],
    unreadCount: 0, pendingCount: 0, firstSequence: null, lastSequence: null, nextBeforeSequence: null, truncated: false };
}
describe("coordination reads retain their existing integrity boundary", () => {
  it("rejects another task's inbox through the actual read hook without consuming any receipts", async () => {
    const f = setupTaskApi(); f.api.getTaskCoordinationInbox.mockResolvedValue(inbox("foreign"));
    const hook = renderHook(() => {
      const query = useTaskCoordination("selected", { active: true });
      // Subscribe to each field the rendered inbox uses, including refresh failures.
      return { data: query.data, isError: query.isError, error: query.error, refetch: query.refetch };
    }, { wrapper: QueryWrapper });
    await waitFor(() => expect(hook.result.current.isError).toBe(true));
    expect(hook.result.current.data).toBeUndefined();
    expect(f.api.getTaskCoordinationInbox).toHaveBeenCalledExactlyOnceWith("selected", undefined, 50);
    expect(writeCalls(f.api)).toBe(0);
  });
  it("keeps the trusted inbox on an invalid continuation response instead of adopting malformed page metadata", async () => {
    const f = setupTaskApi(); const trusted = inbox("selected");
    f.api.getTaskCoordinationInbox.mockResolvedValueOnce(trusted);
    const hook = renderHook(() => {
      const query = useTaskCoordination("selected", { active: true });
      // Subscribe to each field the rendered inbox uses, including refresh failures.
      return { data: query.data, isError: query.isError, error: query.error, refetch: query.refetch };
    }, { wrapper: QueryWrapper });
    await waitFor(() => expect(hook.result.current.data).toEqual(trusted));
    f.api.getTaskCoordinationInbox.mockResolvedValueOnce({ ...trusted, nextBeforeSequence: 0, truncated: true });
    await act(async () => { await hook.result.current.refetch(); });
    await waitFor(() => expect(hook.result.current.isError).toBe(true));
    expect(hook.result.current.data).toEqual(trusted);
    expect(writeCalls(f.api)).toBe(0);
  });
});
