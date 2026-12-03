import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { jsonResponseSize, mcpPrimaryResponse } from "@sovereign/runtime-core";
import { conversationListShape, listConversations, type ConversationListProvider } from "../src/conversation-list.js";

const parse = (value: unknown = {}) => z.object(conversationListShape).strict().parse(value);
const thread = (id: string, title = "Same plan") => ({ id, kind: "chatgpt", title, status: "idle" });
function fixture(pages: Record<string, unknown>) {
  const call = vi.fn<ConversationListProvider["call"]>().mockImplementation(async (_name, input) =>
    pages[String(input.cursor ?? "first")]);
  return { call, list: async (value: unknown = {}) => listConversations({ call }, parse(value)) };
}

describe("minimal native conversation search", () => {
  it("returns no unrelated sidebar, project, pinned IDs or content when a title has no match", async () => {
    const { list, call } = fixture({ first: {
      schemaVersion: 4, threads: [thread("unrelated-id")], nextCursor: null,
      pinnedThreads: [thread("unrelated-pinned")],
      sidebar: { ids: ["private-sidebar-id"], contents: "unrelated".repeat(50_000) },
      projects: [{ id: "unrelated-project", root: "private-path" }],
    } });
    const result = await list({ query: "GPU no matching title" });
    expect(result.threads).toEqual([]);
    expect(result.page).toMatchObject({ scanned: 1, returned: 0, exhausted: true, nextCursor: null });
    const json = JSON.stringify(result);
    for (const value of ["unrelated-id", "unrelated-pinned", "private-sidebar-id", "unrelated-project", "private-path", "sidebar"]) {
      expect(json).not.toContain(value);
    }
    expect(jsonResponseSize(mcpPrimaryResponse(result)).utf8Bytes).toBeLessThan(2000);
    expect(call).toHaveBeenCalledExactlyOnceWith("list_threads", {
      mode: "history", source: "chatgpt", archived: false, limit: 50,
    });
  });

  it("defaults to ten complete summaries, with distinct same-title IDs and no retrieval previews", async () => {
    const rows = Array.from({ length: 17 }, (_, i) => ({
      ...thread("chat-" + i), pinnedIndex: i + 1, summary: "private message preview", projectId: "private-project",
    }));
    const { list } = fixture({ first: { threads: rows, nextCursor: null } });
    const first = await list();
    const second = await list({ cursor: first.page.nextCursor });
    expect(first.threads.map(t => t.id)).toEqual(rows.slice(0, 10).map(t => t.id));
    expect(second.threads.map(t => t.id)).toEqual(rows.slice(10).map(t => t.id));
    expect(second.page.exhausted).toBe(true);
    expect(first.threads.every(t => Object.keys(t).join(",") === "id,kind,title,status")).toBe(true);
  });

  it("filters the selected native source and host, without claiming one empty page exhausts history", async () => {
    const { list, call } = fixture({
      first: { threads: [thread("chat-unrelated")], nextCursor: "native-next" },
      "native-next": { threads: [
        { ...thread("codex-one", "GPU Plan"), kind: "codex", hostId: "host-A", status: { type: "running", output: "private" } },
        { ...thread("wrong-host", "GPU Plan"), kind: "codex", hostId: "host-B" },
      ], nextCursor: null },
    });
    const args = { query: "gpu", source: "codex", hostId: "host-A", archived: true };
    const first = await list(args);
    expect(first.threads).toEqual([]);
    expect(first.page).toMatchObject({ exhausted: false, scanned: 1 });
    const second = await list({ ...args, cursor: first.page.nextCursor });
    expect(second.threads).toEqual([{ id: "codex-one", kind: "codex", hostId: "host-A", title: "GPU Plan", status: "running" }]);
    expect(second.page.exhausted).toBe(true);
    expect(call.mock.lastCall?.[1]).toEqual({ mode: "history", source: "codex", hostId: "host-A", archived: true, limit: 50, cursor: "native-next" });
  });

  it("budgets escaped multibyte text as a complete MCP result and resumes every unconsumed match", async () => {
    const title = '计划😀"\\\n'.repeat(160);
    const rows = Array.from({ length: 15 }, (_, i) => thread("chat-" + i, title + i));
    const { list } = fixture({
      first: { threads: rows, nextCursor: "older" },
      older: { threads: [thread("last", title)], nextCursor: null },
    });
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const result = await list({ limit: 50, ...(cursor ? { cursor } : {}) });
      const size = jsonResponseSize(mcpPrimaryResponse(result));
      expect(size.utf8Bytes).toBeLessThanOrEqual(16_384);
      expect(size.estimatedTokens).toBeLessThanOrEqual(4000);
      expect(result.threads.length).toBeLessThan(rows.length);
      for (const item of result.threads) {
        expect(item.title).toBe(item.id === "last" ? title : rows.find(row => row.id === item.id)!.title);
        ids.push(item.id);
      }
      cursor = result.page.nextCursor ?? undefined;
      expect(ids.length).toBeLessThanOrEqual(16);
    } while (cursor);
    expect(ids).toEqual([...rows.map(row => row.id), "last"]);
  });

  it("resumes the same native page after status changes and returns fresh status", async () => {
    const state = { threads: [thread("a"), thread("b")], nextCursor: null };
    const { list } = fixture({ first: state });
    const first = await list({ limit: 1 });
    state.threads[0]!.status = "running";
    state.threads[1]!.status = "running";
    const second = await list({ limit: 1, cursor: first.page.nextCursor });
    expect(second.threads).toEqual([{ ...thread("b"), status: "running" }]);
    expect(second.page).toMatchObject({ returned: 1, exhausted: true, nextCursor: null });
  });

  it("binds a continuation to its query and detects changed native pages instead of skipping records", async () => {
    const state = { threads: [thread("a"), thread("b")], nextCursor: null };
    const { list, call } = fixture({ first: state });
    const first = await list({ query: "same", limit: 1 });
    await expect(list({ query: "different", cursor: first.page.nextCursor })).rejects.toThrow("does not match");
    expect(call).toHaveBeenCalledTimes(1);
    state.threads.unshift(thread("new"));
    await expect(list({ query: "same", cursor: first.page.nextCursor })).rejects.toThrow("page changed");
  });

  it("rejects an oversized complete first record without clipping strings or returning partial JSON", async () => {
    const { list } = fixture({ first: { threads: [thread("huge", "字".repeat(30_000))], nextCursor: null } });
    await expect(list()).rejects.toMatchObject({ code: "POLICY_DENIED", details: { maxBytes: 16_384, maxEstimatedTokens: 4000 } });
  });

  it("keeps source constraints and request limits strict before contacting the host", async () => {
    const { list, call } = fixture({});
    await expect(list({ hostId: "codex-only" })).rejects.toThrow("only supported for Codex");
    await expect(list({ limit: 51 })).rejects.toThrow();
    await expect(list({ query: "x".repeat(257) })).rejects.toThrow();
    await expect(list({ mode: "recent" })).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });

  it("rejects a native cursor that does not advance", async () => {
    const { list } = fixture({ first: { threads: [], nextCursor: "loop" }, loop: { threads: [], nextCursor: "loop" } });
    const first = await list();
    await expect(list({ cursor: first.page.nextCursor })).rejects.toThrow("did not advance");
  });
});
