import { requireValue, testId } from "./ui-acceptance-browser.mjs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { containedPath } from "./ui-acceptance-fixture.mjs";

/** Batch text uses the durable request-ID bridge, even when its attachment list is empty. */
function installBatchCommitThenReject(api, taskId, content) {
  const name = "sendTaskUserMessageWithAttachments", property = Object.getOwnPropertyDescriptor(api, name);
  if (Object.isFrozen(api) || !property?.writable || typeof property.value !== "function") {
    throw new Error("The real batch-send bridge is not mutable; fault injection was refused.");
  }
  const original = property.value, evidence = {calls: 0, commits: 0, restored: false, requestId: null};
  const wrapper = async function (...args) {
    const request = args[0];
    if (request?.taskId !== taskId || request?.content !== content) return Reflect.apply(original, this, args);
    if (args.length !== 1 || !Array.isArray(request.attachmentIds) || request.attachmentIds.length !== 0 ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(request.requestId ?? "")) {
      throw new Error("The owned batch fault requires an exact text-only durable request.");
    }
    evidence.calls += 1; evidence.requestId = request.requestId;
    await Reflect.apply(original, this, args);
    evidence.commits += 1;
    throw new Error("Acceptance injected a lost batch reply after the real message commit.");
  };
  Object.defineProperty(api, name, {...property, value: wrapper});
  return {snapshot: () => ({...evidence}), restore() {
    if (api[name] !== wrapper) return false;
    Object.defineProperty(api, name, property); evidence.restored = true; return true;
  }};
}

const identity = message => [message.id, message.taskId, message.sequence, message.role, message.agentId, message.agentName,
  message.content, message.createdAt, message.acknowledgedAt];
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

/** Explicit real native recipients; the scoped fault still commits through the actual send API. */
export async function verifyBatchTaskSend(context, {tasks, activeTaskIds}) {
  const {ui, wait, check, capture, fixture} = context;
  requireValue(tasks.length >= 6 && new Set(activeTaskIds).size === activeTaskIds.length &&
    tasks.every(task => activeTaskIds.includes(task.id)), "Batch verification requires six distinct owned active fixtures.");
  const chosen = tasks.slice(0, 2), content = "Owned batch instruction " + fixture.runId + ". Keep each task's existing draft.";
  const key = "__scr_native_batch_fault_" + fixture.runId;
  const histories = async () => Promise.all(activeTaskIds.map(taskId => ui.control("tasks.get", {taskId, messageLimit: 200})));
  const baseline = await histories();
  requireValue(baseline.every(detail => detail.messagesTruncated === false && detail.messages.every(message => message.content !== content)),
    "Batch fixture requires complete histories without the target text.");
  const initial = new Map(baseline.map(detail => [detail.task.id, detail.messages.map(identity)]));
  let installed = false, primaryError = null, stage = "install", beforeEscape = null, escapeComparison = null;
  const dialogState = () => ui.read(
    "const d=$visible('[data-testid=task-batch-dialog]'),a=document.activeElement;return {dialogPresent:!!d,focus:{tag:a?.tagName,role:a?.getAttribute('role'),testId:a?.dataset.testid,insideDialog:!!d?.contains(a)},busyButtons:d?.querySelectorAll('[data-busy=true],[aria-busy=true]').length??0,disabledButtons:d?.querySelectorAll('button:disabled').length??0};");
  const resultRows = () => ui.read(
    "return $allVisible('[data-testid=task-batch-dialog] li[data-task-id][data-result]').map(e=>({taskId:e.dataset.taskId,result:e.dataset.result}));");
  const fault = () => ui.read("return window[arguments[0]]?.snapshot()??null;", key);
  const select = async (taskId, wanted) => {
    const input = await ui.read(
      "const row=$visible('[data-testid=task-batch-dialog] li[data-task-id=\"'+arguments[0]+'\"]'),i=row?.querySelector('input[type=checkbox]');const l=[...i?.labels??[]];return i&&l.length===1?{checked:i.checked,disabled:i.disabled,label:l[0]}:null;", taskId);
    requireValue(input && !input.disabled, "The exact enabled batch recipient is unavailable.");
    if (input.checked !== wanted) await ui.pointer(input.label);
    await wait(() => ui.read(
      "const row=$visible('[data-testid=task-batch-dialog] li[data-task-id=\"'+arguments[0]+'\"]');return row?.querySelector('input[type=checkbox]')?.checked===arguments[1];",
      taskId, wanted), "native batch recipient selection");
  };
  const verifyHistories = async phase => {
    const fresh = await histories(), messages = [];
    for (const detail of fresh) {
      const before = initial.get(detail.task.id), additions = detail.messages.filter(message => message.content === content);
      const selected = chosen.some(task => task.id === detail.task.id);
      requireValue(detail.messagesTruncated === false && before &&
        same(detail.messages.slice(0, before.length).map(identity), before), "Batch " + phase + " changed an existing message.");
      requireValue(detail.messages.length === before.length + (selected ? 1 : 0) && additions.length === (selected ? 1 : 0),
        "Batch " + phase + " duplicated a send or reached an unselected task.");
      if (selected) {
        const added = additions[0];
        requireValue(added.taskId === detail.task.id && added.role === "user" && added.acknowledgedAt === null &&
          Number.isSafeInteger(added.sequence) && added.sequence === (detail.messages[before.length - 1]?.sequence ?? 0) + 1,
          "Batch " + phase + " lost original identity, order or acknowledgement semantics.");
        messages.push({taskId: detail.task.id, messageId: added.id, sequence: added.sequence});
      }
    }
    check("batch-" + phase + "-exact-persisted-recipients", messages.length === chosen.length);
    return messages;
  };
  try {
    installed = await ui.read(
      "if(Object.hasOwn(window,arguments[0]))return false;Object.defineProperty(window,arguments[0],{value:(" +
      installBatchCommitThenReject.toString() + ")(window.sovereign,arguments[1],arguments[2]),configurable:true});return true;",
      key, chosen[1].id, content);
    requireValue(installed, "The exact owned batch lost-reply fault was not installed.");
    await ui.navigate("overview");
    await ui.pointer(testId("task-batch-open"));
    await wait(() => ui.element(testId("task-batch-dialog")), "native batch recipient dialog");
    const empty = await ui.read(
      "const d=$visible('[data-testid=task-batch-dialog]'),send=$visible('[data-testid=task-batch-send]');return {checked:[...d.querySelectorAll('input[type=checkbox]')].filter(e=>e.checked).length,disabled:send?.disabled===true,ids:[...d.querySelectorAll('li[data-task-id]')].map(e=>e.dataset.taskId)};");
    check("batch-does-not-infer-recipients", empty.checked === 0 && empty.disabled &&
      same([...empty.ids].sort(), [...activeTaskIds].sort()));
    for (const task of tasks.slice(0, 5)) await select(task.id, true);
    const limit = await ui.read(
      "const d=$visible('[data-testid=task-batch-dialog]'),sixth=d.querySelector('li[data-task-id=\"'+arguments[0]+'\"] input');return {checked:[...d.querySelectorAll('input[type=checkbox]')].filter(e=>e.checked).length,sixthDisabled:sixth?.disabled===true,sixthChecked:sixth?.checked===true};", tasks[5].id);
    check("batch-selection-bounded-to-five", limit.checked === 5 && limit.sixthDisabled && !limit.sixthChecked);
    for (const task of tasks.slice(2, 5)) await select(task.id, false);
    await ui.fill(testId("task-batch-input"), content);
    await ui.pointer(testId("task-batch-send"));
    stage = "wait-independent-results";
    const mixed = await wait(async () => {
      const rows = await resultRows();
      return rows.length === 2 && rows.find(row => row.taskId === chosen[0].id)?.result === "saved" &&
        rows.find(row => row.taskId === chosen[1].id)?.result === "uncertain" ? rows : null;
    }, "independent saved and lost-reply batch results");
    const beforeReview = await verifyHistories("initial");
    const observedFault = await fault();
    check("batch-lost-reply-committed-once", observedFault.calls === 1 && observedFault.commits === 1);
    check("batch-results-stay-per-task", mixed.every(row => chosen.some(task => task.id === row.taskId)));
    check("batch-uncertain-has-no-blind-retry", await ui.read(
      "const row=$visible('[data-testid=task-batch-dialog] li[data-task-id=\"'+arguments[0]+'\"]');return !!row&&[...row.querySelectorAll('button')].every(e=>!e.textContent.includes('Retry')&&!e.textContent.includes('重试'));", chosen[1].id));
    await capture("batch-independent-saved-and-uncertain.png", {rows: mixed, fault: observedFault});
    stage = "result-dialog-focus";
    beforeEscape = await dialogState();
    check("batch-results-keep-modal-focus", beforeEscape.focus.insideDialog === true);
    stage = "native-escape-close";
    await ui.key("\uE00C");
    await wait(() => ui.read("return !$visible('[data-testid=task-batch-dialog]');"), "batch results closed with native Escape");
    check("batch-native-escape-closes-results", true);
    stage = "reopen-results";
    await ui.navigate("settings"); await ui.navigate("overview");
    await ui.pointer(testId("task-batch-open"));
    await wait(() => ui.element(testId("task-batch-dialog")), "persisted batch result dialog");
    check("batch-result-survives-route", same(await resultRows(), mixed));
    const afterReopen = await verifyHistories("reopen");
    check("batch-reopen-does-not-resend", same(beforeReview, afterReopen) && (await fault()).calls === 1);
    const review = await ui.read(
      "const row=$visible('[data-testid=task-batch-dialog] li[data-task-id=\"'+arguments[0]+'\"]');return [...row?.querySelectorAll('button')??[]].find(e=>['Check result','核对结果'].includes(e.textContent.trim()))??null;", chosen[1].id);
    requireValue(review, "The exact uncertain recipient has no explicit check action.");
    await ui.pointer(review);
    stage = "explicit-review";
    await wait(async () => {
      const rows = await resultRows(); return rows.length === 2 && rows.every(row => row.result === "saved");
    }, "explicit real-history reconciliation of the batch lost reply");
    const afterReview = await verifyHistories("review"), finalFault = await fault();
    check("batch-explicit-review-never-replays", same(beforeReview, afterReview) && finalFault.calls === 1 && finalFault.commits === 1);
    const reviewedFocus = await dialogState();
    check("batch-reviewed-results-keep-modal-focus", reviewedFocus.focus.insideDialog === true);
    await capture("batch-explicit-check-resolved.png", {messages: afterReview, fault: finalFault, focus: reviewedFocus});
    return {mode: "native-pointer-text-send-and-real-commit-lost-reply", recipientIds: chosen.map(task => task.id),
      messages: afterReview, noAutomaticRecipient: true, selectionLimit: 5, mixed, resultRestoredAfterRoute: true,
      explicitReviewOnly: true, lostReplySendCalls: finalFault.calls, lostReplyCommits: finalFault.commits,
      originalHistoriesPreserved: true, unselectedTaskIds: activeTaskIds.filter(id => !chosen.some(task => task.id === id))};
  } catch (error) {
    primaryError = error;
    if (stage === "native-escape-close") {
      escapeComparison = {elementValueClosed: false, beforeActions: await dialogState().catch(() => null),
        attempted: false, commandCompleted: false, actionsClosed: false, errorStage: null, errorCode: null};
      try {
        escapeComparison.attempted = true;
        await context.driver.command("/actions", "POST", {actions: [{type: "key", id: "batch-escape-diagnostic", actions: [
          {type: "keyDown", value: "\uE00C"}, {type: "keyUp", value: "\uE00C"},
        ]}]});
        escapeComparison.commandCompleted = true;
        await wait(() => ui.read("return !$visible('[data-testid=task-batch-dialog]');"), "diagnostic physical Escape comparison", 2_000);
        escapeComparison.actionsClosed = true;
      } catch (comparisonError) {
        escapeComparison.errorStage = escapeComparison.commandCompleted ? "close-not-observed" : "actions-command";
        escapeComparison.errorCode = /^[A-Z0-9_]{1,80}$/u.test(comparisonError?.code ?? "")
          ? comparisonError.code : "ACCEPTANCE_ESCAPE_COMPARISON_FAILED";
      }
    }
    throw error;
  } finally {
    const cleanupErrors = [], diagnostic = {stage, primaryFailurePreserved: primaryError !== null, beforeEscape, escapeComparison};
    const cleanup = async (name, action) => {
      try { return await action(); }
      catch (error) { cleanupErrors.push({stage: name, code: /^[A-Z0-9_]{1,80}$/u.test(error?.code ?? "") ? error.code : "ACCEPTANCE_CLEANUP_FAILED"}); return null; }
    };
    diagnostic.dialog = await cleanup("observe-dialog", dialogState);
    diagnostic.fault = installed ? await cleanup("observe-fault", fault) : null;
    diagnostic.results = await cleanup("observe-results", resultRows);
    if (primaryError !== null) await cleanup("capture-before-cleanup", () => capture("batch-failure-before-cleanup.png", diagnostic));
    if (installed) await cleanup("restore-batch-fault", async () => requireValue(await ui.read(
      "const f=window[arguments[0]];return f?.restore()===true&&delete window[arguments[0]];", key),
      "The scoped native batch fault wrapper was not restored."));
    await cleanup("close-owned-dialog", async () => {
      if (!await ui.element(testId("task-batch-dialog"))) return;
      const close = await ui.read(
        "const d=$visible('[data-testid=task-batch-dialog]');return [...d?.querySelectorAll('button')??[]].find(e=>!e.disabled&&['Done','完成','Cancel','取消'].includes(e.textContent.trim()))??null;");
      requireValue(close, "The owned batch dialog has no enabled close action.");
      await ui.pointer(close);
      await wait(() => ui.read("return !$visible('[data-testid=task-batch-dialog]');"), "owned batch dialog cleanup");
    });
    diagnostic.cleanupErrors = cleanupErrors;
    await cleanup("write-batch-diagnostic", () => writeFile(containedPath(context.directory, join(context.directory, "batch-diagnostic.json")),
      JSON.stringify(diagnostic, null, 2) + "\n", {flag: "wx"}));
    if (cleanupErrors.length > 0 && primaryError === null) throw new Error("Batch fixture cleanup failed: " +
      cleanupErrors.map(error => error.stage + "/" + error.code).join(", ") + ".");
  }
}
