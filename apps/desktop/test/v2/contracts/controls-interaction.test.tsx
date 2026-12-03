// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@lingui/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: () => ({
    matches: false, media: "", addEventListener() {}, removeEventListener() {},
  }) });
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class {
    observe() {} unobserve() {} disconnect() {}
  } });
});
import { i18n, activateLocale } from "../../../src/renderer/i18n/index.js";
import { TextField, TextArea, SearchField, MenuButton, Select } from "../../../src/renderer/ui/index.js";

beforeEach(() => { activateLocale("en"); });
afterEach(() => { cleanup(); });

it.each(["text", "multiline", "search"] as const)("edits the actual %s field through its public interaction selector", (kind) => {
  function Fixture() {
    const [value, setValue] = useState("");
    const props = { label: "Message", value, onChange: setValue, "data-testid": "editable-message" };
    return <I18nProvider i18n={i18n}>
      {kind === "text" ? <TextField {...props}/> : kind === "multiline" ? <TextArea {...props}/> : <SearchField {...props}/>}
      <output data-testid="draft-value">{value}</output>
    </I18nProvider>;
  }
  render(<Fixture/>);
  const target = screen.getByTestId("editable-message");
  expect(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement).toBe(true);
  expect(document.querySelectorAll('[data-testid="editable-message"]').length).toBe(1);
  target.focus();
  expect(document.activeElement).toBe(target);
  fireEvent.change(target, { target: { value: "Message in 中文" } });
  expect(screen.getByTestId("draft-value").textContent).toBe("Message in 中文");
  if (kind === "search") {
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByTestId("draft-value").textContent).toBe("");
  }
});

it("opens a visible named menu and dispatches only the chosen enabled action", async () => {
  const onAction = vi.fn();
  render(<MenuButton label="Add step" showLabel items={[
    { id: "terminal", label: "Terminal" },
    { id: "disabled", label: "Unavailable step", disabled: true, disabledReason: "Capability unavailable" },
  ]} onAction={onAction}/>);
  const trigger = screen.getByRole("button", { name: "Add step" });
  expect(trigger.textContent).toContain("Add step");
  expect(onAction).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  const unavailable = await screen.findByRole("menuitem", { name: "Unavailable step" });
  fireEvent.click(unavailable);
  expect(onAction).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("menuitem", { name: "Terminal" }));
  await waitFor(() => expect(onAction).toHaveBeenCalledExactlyOnceWith("terminal"));
});

it.each([
  ["en", "Choose…"],
  ["zh-CN", "请选择…"],
] as const)("keeps rich option content in the popup and selected labels in the %s trigger", async (locale, placeholder) => {
  const onChange = vi.fn();
  function Fixture() {
    const [value, setValue] = useState("");
    return <I18nProvider i18n={i18n}>
      <Select label="Language" value={value} testId="language-select" onChange={(next) => { onChange(next); setValue(next); }} options={[
        { value: "en", label: "English", description: "English option details" },
        { value: "zh-CN", label: "简体中文", description: "中文选项说明" },
        { value: "unavailable", label: "Unavailable", description: "Disabled option details", disabled: true },
      ]}/>
    </I18nProvider>;
  }
  activateLocale(locale);
  render(<Fixture/>);
  const trigger = screen.getByTestId("language-select");
  const expectClosedLabel = (label: string) => {
    expect(trigger.textContent).toBe(label);
    expect(trigger.querySelector(".sv-option-check, .sv-option-text, .sv-option-label, .sv-option-description")).toBeNull();
    expect(trigger.querySelector(".sv-select-chevron")).not.toBeNull();
  };
  expectClosedLabel(placeholder);
  fireEvent.click(trigger);
  const english = await screen.findByRole("option", { name: /^English/ });
  expect(within(english).getByText("English option details")).toBeTruthy();
  expect(english.querySelector(".sv-option-check")).not.toBeNull();
  const unavailable = screen.getByRole("option", { name: /^Unavailable/ });
  expect(unavailable.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(unavailable);
  expect(onChange).not.toHaveBeenCalled();
  expect(trigger.getAttribute("data-value")).toBe("");

  fireEvent.click(english);
  await waitFor(() => expect(onChange).toHaveBeenNthCalledWith(1, "en"));
  await waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
  expectClosedLabel("English");
  expect(trigger.getAttribute("data-value")).toBe("en");

  fireEvent.click(trigger);
  expect((await screen.findByRole("option", { name: /^English/ })).getAttribute("aria-selected")).toBe("true");
  const chinese = screen.getByRole("option", { name: /^简体中文/ });
  expect(within(chinese).getByText("中文选项说明")).toBeTruthy();
  fireEvent.click(chinese);
  await waitFor(() => expect(onChange).toHaveBeenNthCalledWith(2, "zh-CN"));
  await waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
  expectClosedLabel("简体中文");
  expect(trigger.getAttribute("data-value")).toBe("zh-CN");
  expect(onChange).toHaveBeenCalledTimes(2);
});
