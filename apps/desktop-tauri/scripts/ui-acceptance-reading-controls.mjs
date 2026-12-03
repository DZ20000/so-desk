import { requireValue, setWindowContentSize, testId } from "./ui-acceptance-browser.mjs";
import { setPreferences } from "./ui-acceptance-matrix.mjs";

const stream = '[data-testid="scroll-region"][data-region="conversation"]';

/** Real pointer/key input in the isolated WebView; code copy bytes are covered by component contracts. */
export async function verifyReadingControls(context, { rowSelector, code }) {
  const { ui, driver, wait, check, capture, signal } = context;
  const toggle = rowSelector + " .tasks-md-code-head button[aria-pressed]";
  const read = () => ui.read([
    "const row=document.querySelector(arguments[0]),pre=row?.querySelector('.tasks-md-pre pre');",
    "const button=row?.querySelector('.tasks-md-code-head button[aria-pressed]');",
    "if(!pre||!button)return null;const s=getComputedStyle(pre),r=pre.getBoundingClientRect();",
    "return {code:pre.textContent,pressed:button.getAttribute('aria-pressed'),whiteSpace:s.whiteSpace,",
    "scrollWidth:pre.scrollWidth,clientWidth:pre.clientWidth,width:r.width,",
    "rootOverflow:document.documentElement.scrollWidth>document.documentElement.clientWidth+2,",
    "mode:$visible('[data-testid=app-root]')?.dataset.uiMode,zoom:getComputedStyle(document.documentElement).zoom};",
  ].join("\n"), rowSelector);
  const wrapped = async (name) => {
    const value = await wait(async () => {
      const value = await read();
      return value?.pressed === "true" && /pre-wrap|break-spaces/.test(value.whiteSpace) &&
        value.scrollWidth <= value.clientWidth + 2 ? value : null;
    }, name + " real wrapped code");
    check(name + "-characters-unchanged", value.code === code + "\n");
    check(name + "-no-page-overflow", !value.rootOverflow && value.clientWidth > 0);
    await capture(name + ".png", { readingControls: value });
    return value;
  };
  const draft = await ui.read("return $visible('[data-testid=message-input]')?.value;");
  const taskId = await ui.read("return $visible('[data-testid=task-conversation]')?.dataset.taskId;");
  requireValue(typeof taskId === "string" && taskId.length > 0, "Reading fixture task is missing.");
  const reopen = async () => {
    await ui.navigate("overview");
    const entry = testId("overview-live-tasks") + " " + testId("task-entry") + '[data-task-id="' + taskId + '"]';
    await wait(() => ui.element(entry), "reading fixture on Home");
    await ui.pointer(entry);
    await wait(() => ui.read("return $visible('[data-testid=task-conversation]')?.dataset.taskId===arguments[0];", taskId),
      "same conversation reopened through its Home entry");
  };
  await ui.pointer(rowSelector + " h2");
  const mouseFocus = await ui.read([
    "const e=$visible(arguments[0]),s=e&&getComputedStyle(e);return e?{",
    "focused:document.activeElement===e,visible:e.matches(':focus-visible'),",
    "outline:s.outlineStyle,width:parseFloat(s.outlineWidth),offset:parseFloat(s.outlineOffset),color:s.outlineColor}:null;",
  ].join("\n"), stream);
  check("message-pointer-has-no-selection-like-frame", mouseFocus !== null &&
    (!mouseFocus.visible || mouseFocus.outline === "none" || mouseFocus.width === 0));
  await ui.pointer(testId("message-input"));
  await ui.key("\uE00C");
  const insetFocus = value => value?.visible && value.outline !== "none" &&
    value.width * value.pixelRatio >= 2 - 0.01 && value.offset <= -value.width;
  let lastKeyboardFocus;
  const keyboardFocus = await wait(async () => {
    lastKeyboardFocus = await ui.read([
      "const e=$visible(arguments[0]);if(document.activeElement!==e)return null;",
      "const visible=e.matches(':focus-visible'),s=getComputedStyle(e);",
      "return {visible,outline:s.outlineStyle,width:parseFloat(s.outlineWidth),",
      "offset:parseFloat(s.outlineOffset),color:s.outlineColor,top:e.scrollTop,pixelRatio:devicePixelRatio};",
    ].join("\n"), stream);
    return insetFocus(lastKeyboardFocus) ? lastKeyboardFocus : null;
  }, "native Escape focus style becomes inset").catch(async error => {
    await capture("message-focus-style-failure.png", { mouseFocus, keyboardFocus: lastKeyboardFocus });
    throw error;
  });
  await capture("message-focus-style-observation.png", { mouseFocus, keyboardFocus });
  // WebView snaps outlines to physical pixels before returning computed CSS sizes.
  check("message-keyboard-focus-is-inset", insetFocus(keyboardFocus));
  await ui.key("\uE010");
  const bottom = await wait(() => ui.read("const e=$visible(arguments[0]);return e.scrollTop>20?e.scrollTop:null;", stream),
    "native End reaches overflowing conversation");
  await ui.key("\uE00E");
  const scrolled = await wait(() => ui.read("const e=$visible(arguments[0]);return document.activeElement===e&&e.scrollTop<arguments[1]-4?{top:e.scrollTop}:null;", stream, bottom),
    "native PageUp scrolls focused conversation");
  check("message-keyboard-scroll-preserved", scrolled.top < bottom - 4);
  await capture("message-keyboard-focus-inset.png", { mouseFocus, keyboardFocus, scrollBefore: bottom, scrollAfter: scrolled.top });
  const before = await read();
  requireValue(before?.code === code + "\n", "Native code fixture changed before wrap interaction.");
  check("native-code-default-horizontal-scroll", before.pressed === "false" && before.whiteSpace === "pre" &&
    before.scrollWidth > before.clientWidth + 20);
  await ui.pointer(toggle);
  const wide = await wrapped("native-code-wrap-wide");
  await ui.key("\uE007");
  await wait(async () => (await read())?.pressed === "false", "native Enter disables code wrap");
  check("native-code-wrap-keyboard-toggle", (await read()).code === before.code);

  await ui.menuAction("enter-simple");
  await wait(() => ui.read("return $visible('[data-testid=app-root]')?.dataset.uiMode==='simple';"), "reading Companion mode");
  await setWindowContentSize(driver, 360, 560, signal);
  await ui.pointer(toggle);
  const companion = await wrapped("native-code-wrap-companion");
  check("native-code-wrap-companion-mode", companion.mode === "simple");
  await ui.pointer(testId("exit-simple"));
  await wait(() => ui.read("return $visible('[data-testid=app-root]')?.dataset.uiMode==='full';"), "reading workbench restoration");

  await setWindowContentSize(driver, 1040, 680, signal);
  await setPreferences(context, { language: "zh-CN", theme: "dark", scale: "1.5" });
  await reopen();
  await wait(() => ui.element(toggle), "same code block after real scale change");
  check("native-code-wrap-survives-view-update", (await read())?.pressed === "true");
  await ui.pointer(toggle);
  await wait(async () => (await read())?.pressed === "false", "150 percent unwrap");
  await ui.pointer(toggle);
  const scaled = await wrapped("native-code-wrap-scale-150");
  check("native-code-wrap-scale-150-preference", await ui.read("return document.querySelector('[data-testid=ui-scale-select]')?.dataset.value==='1.5';"));
  await setPreferences(context, { language: "en", theme: "light", scale: "1", reducedMotion: true });
  await setWindowContentSize(driver, 1360, 860, signal);
  await reopen();
  await wait(() => ui.element(toggle), "code controls after reading fixture restoration");
  if ((await read()).pressed === "true") await ui.pointer(toggle);
  check("native-reading-controls-preserve-draft", await ui.read("return $visible('[data-testid=message-input]')?.value===arguments[0];", draft));
  return { mouseFocus, keyboardFocus, scroll: { before: bottom, after: scrolled.top }, wide, companion, scaled,
    pointerAndKeyboardVerified: true, nativeClipboardClaimed: false };
}
