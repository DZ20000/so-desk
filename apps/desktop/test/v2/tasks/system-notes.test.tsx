// @vitest-environment jsdom
import "../tasks-data/environment.js";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MessageItem } from "../../../src/renderer/features/tasks/MessageItem.js";
import { activateLocale } from "../../../src/renderer/i18n/index.js";
import { renderFeature, clearFeatureQueries } from "../settings/component-harness.js";
import { message } from "../tasks-domain/fixtures.js";

const names = new Map([["agent-before", "Gemini"], ["agent-now", "Claude Opus"]]);

function note(content: string, agentNames: ReadonlyMap<string, string> = names) {
  const view = renderFeature(<MessageItem message={message("a", 1, content, { role: "system" })} continued={false}
    announceReceipt={false} hasAgent candidate={false} agentNames={agentNames} />);
  const body = view.container.querySelector("[data-testid=message-body]");
  return { text: body?.textContent, title: body?.getAttribute("title") };
}

beforeEach(() => activateLocale("zh-CN"));
afterEach(() => { cleanup(); clearFeatureQueries(); activateLocale("en"); });

describe("system notes read in the reader's language with agent names", () => {
  it("names who stepped away and who took over, keeping the record as the hover title", () => {
    const left = "Task Agent agent-before was explicitly unassigned.";
    expect(note(left)).toEqual({ text: "Gemini 不再负责这个任务", title: left });
    expect(note("Task ownership explicitly changed from unassigned to agent-now.").text).toBe("Claude Opus 接手了这个任务");
    expect(note("Task ownership explicitly changed from agent-before to agent-now.").text).toBe("从 Gemini 转给 Claude Opus");
  });
  it("falls back to the recorded id when no name is known, and leaves unknown notes literal", () => {
    expect(note("Task Agent ghost was explicitly unassigned.", new Map()).text).toBe("ghost 不再负责这个任务");
    expect(note("Something else happened.")).toEqual({ text: "Something else happened.", title: null });
  });
});
