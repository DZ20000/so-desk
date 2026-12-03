import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assertActive, requireValue, testId } from "./ui-acceptance-browser.mjs";
import { taskSelected } from "./ui-acceptance-conversation.mjs";
import { containedPath } from "./ui-acceptance-fixture.mjs";
import { verifyTaskComparison } from "./ui-acceptance-task-comparison.mjs";
import { chooseSidebarTaskAction } from "./ui-acceptance-sidebar-navigation.mjs";
import { readOwnedTaskWindowInventory } from "./ui-acceptance-task-window-native.mjs";

const inputValue = ui => ui.read("return $visible('[data-testid=message-input]')?.value??null;");
const equalBounds = (left, right) => ["x","y","width","height"].every(key => left?.[key] === right?.[key]);

async function nativeCall(driver, command, input) {
  return driver.command("/execute/async", "POST", {
    script: "const done=arguments[arguments.length-1];const b=window.__TAURI_INTERNALS__;if(!b||typeof b.invoke!=='function'){done({ok:false,error:'native transport missing'});return;}b.invoke(arguments[0],arguments[1]).then(value=>done({ok:true,value}),error=>done({ok:false,error:String(error).slice(0,512)}));",
    args: [command, input],
  });
}

async function windowApi(driver, method, ...args) {
  const result = await driver.command("/execute/async", "POST", {
    script: "const done=arguments[arguments.length-1],api=window.sovereignTaskWindows;const method=arguments[0],args=arguments[1];if(!api||typeof api[method]!=='function'){done({ok:false});return;}Promise.resolve(api[method](...args)).then(value=>done({ok:true,value}),error=>done({ok:false,error:String(error).slice(0,512)}));",
    args: [method, args],
  });
  requireValue(result?.ok === true, "Task window API failed: " + method + ". " + (result?.error ?? ""));
  return result.value;
}

async function handles(driver) {
  const values = await driver.command("/window/handles");
  requireValue(Array.isArray(values) && values.length > 0 && values.length <= 9 &&
    values.every(value => typeof value === "string" && value.length > 0 && value.length <= 256) &&
    new Set(values).size === values.length, "Owned WebDriver window inventory is invalid.");
  return values;
}

async function select(driver, handle) { await driver.command("/window", "POST", { handle }); }

/** Resolve from native registered context, never from a shared renderer URL. */
async function findWindow(driver, expected) {
  const found = [];
  for (const handle of await handles(driver)) {
    await select(driver, handle);
    const result = await nativeCall(driver, "task_window_request", { request: { action: "readContext" } });
    const value = result?.value;
    if (result?.ok && value?.kind === expected.kind &&
      (expected.kind === "main" || value.taskId === expected.taskId)) found.push(handle);
  }
  requireValue(found.length <= 1, "A native Task context was registered to multiple windows.");
  return found[0] ?? null;
}

async function continuationApi(driver, method, ...args) {
  const result = await driver.command("/execute/async", "POST", {
    script: "const done=arguments[arguments.length-1],api=window.sovereign;const method=arguments[0],args=arguments[1];if(!api||typeof api[method]!=='function'){done({ok:false,error:'continuation bridge missing'});return;}Promise.resolve(api[method](...args)).then(value=>done({ok:true,value}),error=>done({ok:false,error:String(error).slice(0,512)}));",
    args: [method, args],
  });
  requireValue(result?.ok === true, "Native continuation API failed: " + method + ". " + (result?.error ?? ""));
  return result.value;
}

/** Read-only native chooser: no provider injection, binding write or AI message. */
async function verifyContinuationChooser(context, taskId, draft) {
  const { driver, ui, wait, check, capture } = context;
  check("continuation-native-bridge-present", await ui.read(
    "return ['getTaskContinuation','listTaskContinuationTargets','bindTaskContinuation','unbindTaskContinuation','retryTaskContinuation'].every(name=>typeof window.sovereign?.[name]==='function');"));
  const before = await continuationApi(driver, "getTaskContinuation", taskId);
  requireValue(before?.schemaVersion === "scr.task-continuation/v1" && before.taskId === taskId &&
    Number.isSafeInteger(before.generation) && before.generation >= 0 && before.binding === null &&
    Array.isArray(before.dispatches) && before.dispatches.length === 0,
    "The isolated native chooser requires a real, unbound Task continuation status.");
  const historyBefore = await ui.control("tasks.get", { taskId, messageLimit: 100 });
  const pages = [];
  for (const kind of ["chatgpt", "codex"]) {
    const page = await continuationApi(driver, "listTaskContinuationTargets", { taskId, kind, limit: 20 });
    requireValue(page?.native === "unpaired" && Array.isArray(page.targets) && page.targets.length === 0 &&
      page.nextCursor === null, "The isolated native chooser unexpectedly has a paired target: " + kind + ".");
    pages.push({ kind, native: page.native, targets: page.targets.length });
  }
  await wait(() => ui.read("const b=$visible('[data-testid=continuation-choose]');return !!b&&!b.disabled&&b.getAttribute('aria-busy')!=='true';"), "native continuation chooser control");
  await ui.pointer(testId("continuation-choose"));
  await wait(() => ui.read("const d=$visible('.task-continuation-dialog[role=dialog]');return !!d&&!d.querySelector('.sv-skeleton');"),
    "native continuation chooser finished reading the isolated connection");
  check("continuation-unpaired-dialog-bind-disabled", await ui.read(
    "const d=$visible('.task-continuation-dialog[role=dialog]'),b=$visible('[data-testid=continuation-bind]');return !!d&&!!b&&b.disabled===true&&!d.querySelector('[role=alert]')&&!d.querySelector('[role=radio]');"));
  await capture("continuation-unpaired.png", { taskId, kind: "native-unpaired-conversation-chooser" });
  await ui.key("\uE00C");
  await wait(() => ui.read("return !$visible('.task-continuation-dialog[role=dialog]');"), "native Escape closed continuation chooser");
  const after = await continuationApi(driver, "getTaskContinuation", taskId);
  const historyAfter = await ui.control("tasks.get", { taskId, messageLimit: 100 });
  const messagesUnchanged = JSON.stringify(historyBefore.messages) === JSON.stringify(historyAfter.messages);
  const bindingUnchanged = after?.taskId === taskId && after.generation === before.generation &&
    JSON.stringify(after.binding) === JSON.stringify(before.binding) &&
    JSON.stringify(after.dispatches) === JSON.stringify(before.dispatches);
  check("continuation-chooser-preserves-task-and-draft", await taskSelected(ui, taskId) && await inputValue(ui) === draft);
  check("continuation-chooser-does-not-send-or-bind", messagesUnchanged && bindingUnchanged);
  return { native: pages, bindingGenerationBefore: before.generation, bindingGenerationAfter: after.generation,
    messageCount: historyBefore.messages.length, messagesUnchanged, bindingUnchanged, closedWithNativeEscape: true };
}

export async function verifyTaskWindows(context, { live, mcp, agentId }) {
  const { driver, ui, wait, check, capture, directory, fixture, processId, refreshProcessProof, environment, signal } = context;
  const main = await driver.command("/window");
  const initialHandles = await handles(driver);
  requireValue(initialHandles.length === 1 && initialHandles[0] === main, "Task window acceptance requires one initial main window.");
  const initialContext = await windowApi(driver, "readContext");
  requireValue(initialContext?.kind === "main", "Task window acceptance did not begin in the workbench.");
  const ready = JSON.parse(await readFile(containedPath(directory, join(directory, "ready.json")), "utf8"));
  const runtimeId = ready.resources.processes.find(entry => entry.role === "runtime-host")?.processId;
  const initialProof = await refreshProcessProof();
  const hostIdentity = initialProof.processes.find(entry => entry.processId === runtimeId);
  requireValue(hostIdentity && ready.uiAcceptance?.processId === processId && typeof context.executable === "string",
    "Task window acceptance requires the original RuntimeHost and launcher identities.");
  const desktopExecutable = context.executable;
  const mainWindowId = (await driver.readNativeWindow()).windowId;
  const inventory = async (processProof) => readOwnedTaskWindowInventory({
    processId, mainWindowId, processProof: processProof ?? await refreshProcessProof(), executable: desktopExecutable, environment, signal,
  });
  const childControl = async (method, params = {}) => {
    const response = await nativeCall(driver, "task_window_control_call", { method, params });
    requireValue(response?.ok === true, "Child Task IPC failed: " + method + ". " + (response?.error ?? ""));
    return response.value;
  };
  const selectTask = async taskId => {
    const handle = await wait(() => findWindow(driver, { kind: "task", taskId }), "registered Task window " + taskId);
    await select(driver, handle);
    await wait(() => ui.read("const e=$visible('[data-testid=app-root]');return e?.dataset.windowKind==='task'&&e.dataset.taskId===arguments[0]&&e.dataset.uiMode==='simple'&&$visible('[data-testid=task-conversation]')?.dataset.taskId===arguments[0]&&!!$visible('[data-testid=message-input]');", taskId),
      "mounted isolated Task renderer");
    return handle;
  };
  const evidence = { taskIds: { a: live.id, b: fixture.historyTaskId }, rejected: [], geometry: {}, counts: {} };
  let originalDraft;
  try {
    await windowApi(driver, "showInWorkbench", live.id);
    await wait(() => taskSelected(ui, live.id), "workbench Task before independent window");
    await wait(() => ui.read("return $visible('[data-testid=app-root]')?.dataset.uiMode==='full';"), "workbench mode before independent window");
    originalDraft = await inputValue(ui);
    const mainDraft = "Main-window unsent draft " + fixture.runId;
    const aDraft = "Task A window unsent draft " + fixture.runId;
    const bDraft = "Task B window unsent draft " + fixture.runId;
    await ui.fill(testId("message-input"), mainDraft);
    evidence.continuationChooser = await verifyContinuationChooser(context, live.id, mainDraft);
    const detailB = await ui.control("tasks.get", { taskId: fixture.historyTaskId, messageLimit: 1 });
    evidence.comparison = await verifyTaskComparison(context, { first: live, second: detailB.task, mcp, agentId,
      revealTask: taskId => windowApi(driver, "showInWorkbench", taskId) });
    await chooseSidebarTaskAction(context,live.id,"window");
    const a = await selectTask(live.id);
    evidence.counts.first = (await handles(driver)).length;
    check("task-window-opens-one-child", evidence.counts.first === 2 && a !== main);
    check("task-window-does-not-copy-parent-draft", await inputValue(ui) === "");
    await ui.fill(testId("message-input"), aDraft);
    check("task-window-no-global-controls", await ui.read("return !$visible('[data-testid=exit-simple]')&&!$visible('[data-testid=task-open-window]')&&!$visible('[data-testid=nav-settings]')&&!$visible('[data-testid=companion-task-switcher]');"));
    await capture("task-window-a.png", { taskId: live.id, kind: "independent-native-window" });
    await select(driver, main);
    await chooseSidebarTaskAction(context,live.id,"window");
    const reused = await selectTask(live.id);
    check("task-window-reuses-same-task", reused === a && (await handles(driver)).length === 2 && await inputValue(ui) === aDraft);
    await select(driver, main);
    check("task-window-parent-draft-independent", await inputValue(ui) === mainDraft);
    // A narrow workbench plus a different Task has enough room on the native matrix display.
    await ui.menuAction("enter-simple");
    await wait(() => ui.read("return $visible('[data-testid=app-root]')?.dataset.uiMode==='simple';"), "workbench Companion mode before side by side");
    const openedB = await windowApi(driver, "open", fixture.historyTaskId, { beside: true });
    const b = await selectTask(fixture.historyTaskId);
    check("task-window-second-task-independent", openedB?.outcome === "opened" && b !== a && b !== main && (await handles(driver)).length === 3);
    await ui.fill(testId("message-input"), bDraft);
    await capture("task-window-b.png", { taskId: fixture.historyTaskId, kind: "independent-native-window" });
    const nativeBefore = await inventory();
    const mainNative = await driver.readNativeWindow();
    const rowB = nativeBefore.filter(row => row.title === detailB.task.title + " — Sovereign");
    const rowA = nativeBefore.filter(row => row.title === live.title + " — Sovereign");
    requireValue(rowA.length === 1 && rowB.length === 1 && nativeBefore.some(row => row.native.windowId === mainNative.windowId),
      "Native Task HWND identities are not unique.");
    const rect = rowB[0].native.physicalBounds, mainRect = mainNative.physicalBounds;
    check("task-window-real-native-side-by-side", mainRect.x + mainRect.width <= rect.x &&
      mainRect.y === rect.y && mainRect.height === rect.height);
    evidence.geometry.beside = { main: mainNative, a: rowA[0].native, b: rowB[0].native,
      authority: "owned-win32-per-monitor-v2" };

    for (const [name, command, input] of [
      ["main-control", "control_call", { method: "state.get", params: {} }],
      ["cross-task-read", "task_window_control_call", { method: "tasks.get", params: { taskId: live.id, messageLimit: 1 } }],
      ["workspace-list", "task_window_control_call", { method: "tasks.snapshot", params: { offset: 0, limit: 1 } }],
      ["task-organization", "task_window_control_call", { method: "tasks.organize", params: { mode: "preview", operation: "archive", projectId: detailB.task.projectId, taskIds: [fixture.historyTaskId] } }],
      ["cross-task-open", "task_window_request", { request: { action: "open", taskId: live.id, beside: false } }],
      ["cross-task-workbench", "task_window_request", { request: { action: "showInWorkbench", taskId: live.id } }],
      ["main-layout", "task_window_chrome", { request: { action: "setLayoutMode", mode: "full" } }],
      ["generic-other-window-zoom", "plugin:webview|set_webview_zoom", { label: "main", value: 1.5 }],
    ]) {
      const response = await nativeCall(driver, command, input);
      evidence.rejected.push({ name, rejected: response?.ok === false });
      check("task-window-rejects-" + name, response?.ok === false);
    }
    const ownB = await childControl("tasks.get", { taskId: fixture.historyTaskId, messageLimit: 1 });
    check("task-window-authorized-own-task", ownB.task.id === fixture.historyTaskId);
    requireValue((await nativeCall(driver, "task_window_set_ui_scale", { scale: 1 }))?.ok === true, "Child scale baseline failed.");
    await driver.command("/execute/async", "POST", { script: "const done=arguments[arguments.length-1];requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)));", args: [] });
    const bScaleBefore = await ui.read("return devicePixelRatio;");
    await select(driver, main);
    const mainScaleBefore = await ui.read("return devicePixelRatio;");
    await select(driver, b);
    requireValue((await nativeCall(driver, "task_window_set_ui_scale", { scale: 1.25 }))?.ok === true, "Child scale command failed.");
    await wait(async () => Math.abs(await ui.read("return devicePixelRatio;") / bScaleBefore - 1.25) < 0.02, "own child WebView scale");
    await select(driver, main);
    check("task-window-scale-does-not-change-main", await ui.read("return devicePixelRatio;") === mainScaleBefore);
    await select(driver, b);
    requireValue((await nativeCall(driver, "task_window_set_ui_scale", { scale: 1 }))?.ok === true, "Child scale reset failed.");
    await wait(async () => Math.abs(await ui.read("return devicePixelRatio;") - bScaleBefore) < 0.02, "child scale reset");
    await select(driver, a);
    check("task-window-multiple-drafts-preserved", await inputValue(ui) === aDraft);
    await ui.pointer(testId("task-window-workbench"));
    await select(driver, main);
    await wait(() => taskSelected(ui, live.id), "child return selected same Task in workbench");
    await wait(() => ui.read("return $visible('[data-testid=app-root]')?.dataset.uiMode==='full';"), "child return restored workbench mode");
    check("task-window-return-keeps-main-draft", await inputValue(ui) === mainDraft);
    const nativeAfterMode = await inventory();
    const afterA = nativeAfterMode.find(row => row.native.windowId === rowA[0].native.windowId)?.native;
    const afterB = nativeAfterMode.find(row => row.native.windowId === rowB[0].native.windowId)?.native;
    check("task-window-main-mode-keeps-child-bounds", equalBounds(afterA?.physicalBounds, rowA[0].native.physicalBounds) &&
      equalBounds(afterB?.physicalBounds, rowB[0].native.physicalBounds));
    evidence.geometry.afterMainMode = { a: afterA, b: afterB };
    await ui.navigate("overview");
    await select(driver, a);
    check("task-window-main-route-does-not-change-child", await taskSelected(ui, live.id) && await inputValue(ui) === aDraft);
    const content = "Native Task window message " + fixture.runId;
    await ui.fill(testId("message-input"), content);
    await ui.pointer(testId("message-send"));
    const saved = await wait(async () => {
      const detail = await childControl("tasks.get", { taskId: live.id, messageLimit: 100 });
      const messages = detail.messages.filter(message => message.role === "user" && message.content === content);
      return messages.length === 1 ? messages[0] : null;
    }, "child message persisted through same RuntimeHost");
    evidence.userMessageId = saved.id;
    check("task-window-send-scoped-to-task", saved.taskId === live.id);
    await select(driver, b);
    check("task-window-other-child-draft-after-send", await inputValue(ui) === bDraft);
    await select(driver, main);
    await windowApi(driver, "showInWorkbench", live.id);
    await wait(() => taskSelected(ui, live.id), "workbench return after child send");
    await wait(() => ui.read("return [...document.querySelectorAll('[data-testid=task-message]')].some(e=>e.dataset.messageId===arguments[0]);", saved.id),
      "shared task history visible in workbench");
    check("task-window-broadcast-keeps-main-draft", await inputValue(ui) === mainDraft);
    await select(driver, a);
    let closeA = "completed";
    try { await ui.pointer(testId("window-close")); } catch { closeA = "closed-during-pointer-response"; }
    await wait(async () => !(await handles(driver)).includes(a), "closing first child window");
    await select(driver, b);
    check("task-window-one-close-keeps-other-child", await inputValue(ui) === bDraft &&
      (await childControl("state.get")).phase === "running");
    await select(driver, main);
    const afterCloseA = await ui.control("tasks.get", { taskId: live.id, messageLimit: 100 });
    check("task-window-close-does-not-end-task", afterCloseA.task.status === live.status &&
      afterCloseA.messages.some(message => message.id === saved.id));
    await select(driver, b);
    let closeB = "completed";
    try { await ui.pointer(testId("window-close")); } catch { closeB = "closed-during-pointer-response"; }
    await wait(async () => (await handles(driver)).length === 1 && (await handles(driver))[0] === main, "closing final child window");
    await select(driver, main);
    const finalProof = await refreshProcessProof();
    check("task-window-original-host-survives", finalProof.processes.some(entry =>
      entry.processId === runtimeId && entry.startedAt === hostIdentity.startedAt) &&
      (await ui.control("state.get")).phase === "running");
    const finalNative = await inventory(finalProof);
    check("task-window-no-native-child-leak", finalNative.length === 1 && finalNative[0].native.windowId === mainNative.windowId);
    const finalA = await ui.control("tasks.get", { taskId: live.id, messageLimit: 100 });
    const finalB = await ui.control("tasks.get", { taskId: fixture.historyTaskId, messageLimit: 100 });
    check("task-window-unsent-drafts-never-persist", [...finalA.messages, ...finalB.messages].every(message =>
      ![mainDraft, aDraft, bDraft].includes(message.content)));
    await ui.fill(testId("message-input"), originalDraft ?? "");
    evidence.counts.final = 1;
    evidence.close = { a: closeA, b: closeB, runtimeProcessId: runtimeId, sameRuntimeIdentity: true };
    evidence.processProof = { initial: initialProof.evidence, final: finalProof.evidence };
    evidence.geometry.final = finalNative;
    assertActive(signal);
    await writeFile(containedPath(directory, join(directory, "task-windows-observation.json")),
      JSON.stringify({ schemaVersion: "scr.tauri-ui-task-windows/v1", ...evidence }, null, 2) + "\n", { flag: "wx" });
    return evidence;
  } finally {
    const available = await handles(driver).catch(() => []);
    if (available.includes(main)) await select(driver, main);
  }
}
