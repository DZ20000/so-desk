import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createNativeConversationContinuationProvider } from "@sovereign/gateway/continuation";
import { taskContinuationOwnerOptions } from "../src/task-continuation-owner.js";

vi.mock("@sovereign/gateway/continuation", () => ({ createNativeConversationContinuationProvider: vi.fn(() => ({ factoryFixture: true })) }));

describe("Authoritative local continuation composition", () => {
  it("does not construct providers without the consumed product-owner grant", () => {
    vi.mocked(createNativeConversationContinuationProvider).mockClear();
    expect(taskContinuationOwnerOptions({ SOVEREIGN_CONTINUATION_AIWEB_MODEL: "explicit-model" }, "fixture-state", false)).toEqual({});
    expect(createNativeConversationContinuationProvider).not.toHaveBeenCalled();
  });
  it("constructs only on demand, keeps AIWeb off by default, and uses the bound Task workspace", () => {
    vi.mocked(createNativeConversationContinuationProvider).mockClear();
    const environment = {}, options = taskContinuationOwnerOptions(environment, "fixture-state", true);
    expect(options.taskContinuationAiwebConfigured).toBe(false);
    expect(createNativeConversationContinuationProvider).not.toHaveBeenCalled();
    options.taskContinuationProviderFactory!("explicit-task-workspace");
    expect(createNativeConversationContinuationProvider).toHaveBeenCalledExactlyOnceWith({ environment });
  });
  it("uses only an explicit trusted model and never treats an invalid value as configured", () => {
    vi.mocked(createNativeConversationContinuationProvider).mockClear();
    const environment = { SOVEREIGN_CONTINUATION_AIWEB_MODEL: "explicit-model" };
    const options = taskContinuationOwnerOptions(environment, "fixture-state", true);
    expect(options.taskContinuationAiwebConfigured).toBe(true);
    options.taskContinuationProviderFactory!("bound-project");
    expect(createNativeConversationContinuationProvider).toHaveBeenCalledExactlyOnceWith({ environment,
      aiweb: { workspaceRoot: "bound-project", stateRoot: join("fixture-state", "task-continuation", "aiweb"), model: "explicit-model", environment } });
    expect(taskContinuationOwnerOptions({ SOVEREIGN_CONTINUATION_AIWEB_MODEL: "\ninvalid" }, "fixture-state", true).taskContinuationAiwebConfigured).toBe(false);
  });
});
