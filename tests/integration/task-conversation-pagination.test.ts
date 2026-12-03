import { expect, it } from "vitest";
import { fixture } from "./task-registry-fixture.js";

  it("keeps the same byte budget on older pages and rejects malformed cursors", async () => {
    const { registry, workspace } = await fixture();
    const task = registry.createTask({ title: "Large history" }, "chatgpt-web", workspace);
    for (let index = 0; index < 50; index += 1) registry.addUserMessage(task.id, "😀".repeat(3998));
    const first = registry.detail(task.id, 300);
    expect(first.messagesTruncated).toBe(true);
    const older = registry.detail(task.id, 100, first.oldestMessageSequence!);
    expect(older.messages.length).toBeGreaterThan(0);
    expect(older.newestMessageSequence!).toBeLessThan(first.oldestMessageSequence!);
    expect(Buffer.byteLength(JSON.stringify(older, null, 2), "utf8")).toBeLessThanOrEqual(640 * 1024);
    for (const cursor of [0, -1, 0.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => registry.detail(task.id, 100, cursor)).toThrow();
    }
  });
