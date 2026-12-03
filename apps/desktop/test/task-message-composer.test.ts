import { describe, expect, it } from "vitest";

import {
  isTaskMessageSubmitShortcut,
  TASK_MESSAGE_MAX_LENGTH,
  taskMessageCanSubmit,
  taskMessageContent,
} from "../src/renderer/task-message-composer.js";

describe("task message composer", () => {
  it("normalizes content and enforces the registry length boundary", () => {
    expect(taskMessageContent("  Keep validating.  ")).toBe("Keep validating.");
    expect(taskMessageContent("   ")).toBeNull();
    expect(
      taskMessageContent("x".repeat(TASK_MESSAGE_MAX_LENGTH)),
    ).toHaveLength(TASK_MESSAGE_MAX_LENGTH);
    expect(() =>
      taskMessageContent("x".repeat(TASK_MESSAGE_MAX_LENGTH + 1)),
    ).toThrow("cannot exceed 8000 characters");
  });

  it("derives submit eligibility", () => {
    expect(taskMessageCanSubmit("")).toBe(false);
    expect(taskMessageCanSubmit("   ")).toBe(false);
    expect(taskMessageCanSubmit("Continue")).toBe(true);
    expect(taskMessageCanSubmit("x".repeat(TASK_MESSAGE_MAX_LENGTH + 1))).toBe(
      false,
    );
  });

  describe.each([
    { shortcut: "Enter", ctrlKey: false, metaKey: false },
    { shortcut: "Ctrl+Enter", ctrlKey: true, metaKey: false },
    { shortcut: "Command+Enter", ctrlKey: false, metaKey: true },
  ])("$shortcut", ({ ctrlKey, metaKey }) => {
    const event = {
      key: "Enter",
      ctrlKey,
      metaKey,
      shiftKey: false,
      isComposing: false,
      keyCode: 13,
    };

    it("submits the draft", () => {
      expect(isTaskMessageSubmitShortcut(event)).toBe(true);
    });

    it("leaves Shift+Enter to insert a newline", () => {
      expect(isTaskMessageSubmitShortcut({ ...event, shiftKey: true })).toBe(false);
    });

    it("does not submit while confirming an IME candidate", () => {
      expect(isTaskMessageSubmitShortcut({ ...event, isComposing: true })).toBe(false);
    });

    it("does not submit an IME processing key after isComposing clears", () => {
      expect(isTaskMessageSubmitShortcut({ ...event, keyCode: 229 })).toBe(false);
    });
  });

  it.each(["Escape", "a", " ", "Process"])("does not submit for %j", (key) => {
    expect(isTaskMessageSubmitShortcut({
      key,
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      isComposing: false,
    })).toBe(false);
  });
});
