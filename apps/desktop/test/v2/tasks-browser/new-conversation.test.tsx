// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderFeature } from "../settings/component-harness.js";
import { setupOverview } from "../overview/fixtures.js";
import { Sidebar } from "../../../src/renderer/app/shell/Sidebar.js";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
it("uses the configured default, selects Pro and preserves the exact request for status", async () => {
  const { api } = setupOverview([]);
  const names = ["conversations.creation_route", "conversations.create", "conversations.create_status", "conversations.create_recover"];
  const sendModelText = vi.fn(async () => ({ text: "Local fixture reply" }));
  Object.assign(api, { getManifest: vi.fn(async () => ({ tools: names.map(name => ({ name })) })),
    listModels: vi.fn(async () => ({ models: [{ id: "6.2" }] })), sendModelText });
  api.invokeTool.mockImplementation(async (name: string, input: Record<string, unknown>) => {
    if (name === "conversations.creation_route") return { modelSelection: { complete: false, defaultModel: "6.2 high", variants: [
      { id: "6.2 high", family: "6.2", effort: "high", availability: "unknown" },
      { id: "6.2 xhigh", family: "6.2", effort: "xhigh", availability: "unknown" },
      { id: "6.2 pro", family: "6.2", effort: "pro", availability: "unknown" },
    ] } };
    return { jobId: input.jobId, status: name === "conversations.create_status" ? "complete" : "running", conversationUrl: "https://chatgpt.com/c/fixture-id" };
  });
  renderFeature(<Sidebar route={{ id: "overview" }} rail={false}/>);
  fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
  const trigger = await screen.findByRole("button", { name: "Model and effort" });
  await waitFor(() => expect(trigger.textContent).toContain("High"));
  expect(trigger.textContent).not.toContain("Extra high");
  expect(api.invokeTool.mock.calls.filter(([name]) => name === "conversations.create")).toHaveLength(0);
  fireEvent.click(trigger);
  expect(await screen.findByRole("menuitem", { name: "GPT-6.2 · API" })).toBeTruthy();
  fireEvent.click(await screen.findByRole("menuitem", { name: "GPT-6.2 · ChatGPT" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Pro" }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(trigger.textContent).toContain("Pro");
  fireEvent.change(screen.getByRole("textbox", { name: "First message" }), { target: { value: "Fixture only" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  const check = await screen.findByRole("button", { name: "Check progress" });
  expect(screen.queryByRole("link", { name: "Open created conversation" })).toBeNull();
  fireEvent.click(check);
  await screen.findByRole("link", { name: "Open created conversation" });
  const sent = api.invokeTool.mock.calls.find(([name]) => name === "conversations.create")!;
  const status = api.invokeTool.mock.calls.find(([name]) => name === "conversations.create_status")!;
  expect(sent[1]).toMatchObject({ prompt: "Fixture only", model: "6.2 pro" });
  expect(status[1]).toEqual({ jobId: sent[1].jobId });
  expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
  expect(sendModelText).not.toHaveBeenCalled();
});

it("keeps a local selection when the connected ChatGPT catalog arrives later and sends to that source", async () => {
  const { api } = setupOverview([]);
  const names = ["conversations.creation_route", "conversations.create", "conversations.create_status", "conversations.create_recover"];
  let resolveRoute!: (value: unknown) => void;
  api.invokeTool.mockImplementation(() => new Promise(resolve => { resolveRoute = resolve; }));
  const sendModelText = vi.fn(async () => ({ text: "Local fixture reply" }));
  Object.assign(api, { getManifest: vi.fn(async () => ({ tools: names.map(name => ({ name })) })),
    listModels: vi.fn(async () => ({ models: [{ id: "6.2" }] })), sendModelText });
  renderFeature(<Sidebar route={{ id: "overview" }} rail={false}/>);
  fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
  const trigger = await screen.findByRole("button", { name: "Model and effort" });
  await waitFor(() => expect(trigger.textContent).toContain("GPT-6.2"));
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("menuitem", { name: "GPT-6.2" }));
  resolveRoute({ modelSelection: { variants: [{ id: "6.2 xhigh", family: "6.2", effort: "xhigh" }] } });
  await waitFor(() => expect(trigger.textContent).toContain("GPT-6.2 · API"));
  fireEvent.click(trigger);
  expect(await screen.findByRole("menuitem", { name: "GPT-6.2 · ChatGPT" })).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitem", { name: "GPT-6.2 · API" }));
  fireEvent.change(screen.getByRole("textbox", { name: "First message" }), { target: { value: "Local only" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("Local fixture reply");
  expect(sendModelText).toHaveBeenCalledExactlyOnceWith("6.2", "Local only");
  expect(api.invokeTool.mock.calls.map(([name]) => name)).toEqual(["conversations.creation_route"]);
  expect(api.sendTaskUserMessage).not.toHaveBeenCalled();
});

it("shows an unavailable state without manufacturing models or sending", async () => {
  const { api } = setupOverview([]);
  renderFeature(<Sidebar route={{ id: "overview" }} rail={false}/>);
  fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
  await screen.findByText("Conversation provider is not configured or available.");
  expect(screen.getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(true);
  expect(api.invokeTool).not.toHaveBeenCalled();
});

it.each(["chatgpt", "api"])("keeps the other catalog usable when %s discovery fails", async failed => {
  const { api } = setupOverview([]);
  const names = ["conversations.creation_route", "conversations.create", "conversations.create_status", "conversations.create_recover"];
  Object.assign(api, {
    getManifest: vi.fn(async () => { if (failed === "chatgpt") throw new Error("Fixture unavailable"); return { tools: names.map(name => ({ name })) }; }),
    listModels: vi.fn(async () => { if (failed === "api") throw new Error("Fixture unavailable"); return { models: [{ id: "local-fixture" }] }; }),
  });
  api.invokeTool.mockResolvedValue({ modelSelection: { variants: [{ id: "6.2 xhigh", family: "6.2", effort: "xhigh" }] } });
  renderFeature(<Sidebar route={{ id: "overview" }} rail={false}/>);
  fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
  const trigger = await screen.findByRole("button", { name: "Model and effort" });
  await waitFor(() => expect(trigger.textContent).toContain(failed === "api" ? "Extra high" : "local-fixture"));
  fireEvent.change(screen.getByRole("textbox", { name: "First message" }), { target: { value: "Prepared only" } });
  expect(screen.getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(false);
  expect(api.invokeTool.mock.calls.some(([name]) => name === "conversations.create")).toBe(false);
});
