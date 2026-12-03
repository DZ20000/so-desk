import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { assertActive, requireValue, testId } from "./ui-acceptance-browser.mjs";
import { readConversation, taskSelected } from "./ui-acceptance-conversation.mjs";
import { containedPath, readOwner } from "./ui-acceptance-fixture.mjs";

/** Test-only fault: the real write finishes, then only its client reply fails. */
export function installCommitThenReject(api, taskId, content) {
  const identified = typeof api.sendTaskUserMessageWithAttachments === "function" &&
    typeof api.getTaskAttachmentCapabilities === "function" && typeof api.inspectTaskAttachments === "function";
  const name = identified ? "sendTaskUserMessageWithAttachments" : "sendTaskUserMessage";
  const property = Object.getOwnPropertyDescriptor(api, name);
  if (Object.isFrozen(api) || !property || !property.writable || typeof property.value !== "function") {
    throw new Error("The real task-send bridge is not mutable; fault injection was refused.");
  }
  const original = property.value;
  const evidence = { calls: 0, commits: 0, restored: false, ...(identified ? { method: name, requestIds: [] } : {}) };
  const wrapper = async function (...args) {
    const matches = identified
      ? args[0]?.taskId === taskId && args[0]?.content === content &&
        Array.isArray(args[0]?.attachmentIds) && args[0].attachmentIds.length === 0 &&
        typeof args[0]?.requestId === "string" && args[0].requestId.length > 0
      : args[0] === taskId && args[1] === content;
    if (!matches) return Reflect.apply(original, this, args);
    evidence.calls += 1;
    if (identified) evidence.requestIds.push(args[0].requestId);
    await Reflect.apply(original, this, args);
    evidence.commits += 1;
    throw new Error("Acceptance injected a lost reply after the real message commit.");
  };
  Object.defineProperty(api, name, { ...property, value: wrapper });
  return {
    snapshot: () => ({ ...evidence }),
    restore: () => {
      if (api[name] !== wrapper) return false;
      Object.defineProperty(api, name, property);
      evidence.restored = true;
      return true;
    },
  };
}

const MESSAGE_IDENTITY_FIELDS = ["id", "taskId", "sequence", "role", "agentId", "agentName", "content", "createdAt", "requestId"];
const sameMessageIdentity = (left, right) => MESSAGE_IDENTITY_FIELDS.every(field => left?.[field] === right?.[field]) &&
  JSON.stringify(left?.attachments ?? []) === JSON.stringify(right?.attachments ?? []);

/** Complete synthetic history must retain its baseline and add only the intended user write. */
export function inspectUncertainHistory(baseline, current, taskId, content, committed = null) {
  requireValue(typeof content === "string" && content.length > 0, "The lost-reply target content is unavailable.");
  for (const history of [baseline, current]) {
    requireValue(history?.task?.id === taskId && history.messagesTruncated === false && Array.isArray(history.messages) &&
      history.task.messageCount === history.messages.length &&
      history.oldestMessageSequence === (history.messages[0]?.sequence ?? null) &&
      history.newestMessageSequence === (history.messages.at(-1)?.sequence ?? null),
    "Lost-reply evidence requires complete persisted history and matching count/sequence metadata.");
    const ids = new Set();
    let previous = 0;
    for (const message of history.messages) {
      requireValue(typeof message.id === "string" && message.id.length > 0 && !ids.has(message.id) &&
        message.taskId === taskId && Number.isSafeInteger(message.sequence) && message.sequence > previous &&
        ["system", "assistant", "user"].includes(message.role) && typeof message.content === "string" &&
        typeof message.createdAt === "string" && Number.isFinite(Date.parse(message.createdAt)) &&
        [message.agentId, message.agentName].every(value => value === null || typeof value === "string"),
      "Lost-reply history contains an invalid, duplicate or reordered message identity.");
      ids.add(message.id); previous = message.sequence;
    }
  }
  requireValue(baseline.messages.every(message => message.role !== "user" && !message.content.includes(content)),
    "The lost-reply baseline already contains a user message or the target content.");
  requireValue(current.messages.length >= baseline.messages.length && current.messages.length <= baseline.messages.length + 1,
    "The UI replayed the committed message or changed the baseline message count.");
  requireValue(baseline.messages.every((message, index) => sameMessageIdentity(message, current.messages[index]) &&
    message.acknowledgedAt === current.messages[index].acknowledgedAt),
  "The lost-reply baseline identity, sequence, role or content changed.");
  const added = current.messages[baseline.messages.length] ?? null;
  if (added !== null) requireValue(added.role === "user" && added.content === content && added.acknowledgedAt === null &&
    added.sequence === (baseline.messages.at(-1)?.sequence ?? 0) + 1,
  "Lost-reply recovery added a different message, changed its sequence or acknowledged the user message.");
  if (committed !== null) requireValue(added !== null && sameMessageIdentity(added, committed),
    "The committed lost-reply message was removed or its identity, sequence, role or content changed.");
  return added;
}

export async function verifyUncertainSend(context) {
  const { ui, mcp, fixture, wait, check, capture, signal } = context;
  const directory = dirname(fixture.workspaceDirectory), owner = await readOwner(directory);
  requireValue(owner.runId === fixture.runId, "The lost-reply evidence directory does not belong to this run.");
  const task = await mcp.tool("tasks.create", {
    projectRoot: fixture.workspaceDirectory, projectName: "Acceptance live project",
    title: "Acceptance lost-reply fixture", category: "testing", status: "running",
    summary: "An isolated committed write with a deliberately rejected client reply.",
    currentStep: "Verify uncertain delivery without replay", agentId: "ui-acceptance-fault-agent",
    agentName: "Acceptance fault fixture", idempotencyKey: "ui-acceptance-lost-reply-task",
  });
  requireValue(typeof task?.id === "string" && /^[a-zA-Z0-9_-]+$/u.test(task.id), "The isolated fault task ID is invalid.");
  const content = `Acceptance lost-reply instruction ${fixture.runId}. 保留结果不确定的草稿。`;
  const key = `__scr_acceptance_fault_${fixture.runId}`;
  const entry = `${testId("overview-live-tasks")} ${testId("task-entry")}[data-task-id="${task.id}"]`;
  await ui.navigate("overview");
  await wait(() => ui.element(entry), "owned lost-reply task entry");
  await ui.pointer(entry);
  await wait(() => taskSelected(ui, task.id), "owned lost-reply conversation");
  const installed = await ui.read(`
    if(!window.__TAURI_INTERNALS__||Object.hasOwn(window,arguments[0]))return false;
    const fault=(${installCommitThenReject.toString()})(window.sovereign,arguments[1],arguments[2]);
    Object.defineProperty(window,arguments[0],{value:fault,configurable:true,enumerable:false,writable:false});
    return true;`, key, task.id, content);
  requireValue(installed === true, "The owned-window lost-reply fault was not installed.");
  const snapshot = () => ui.read("return window[arguments[0]]?.snapshot()??null;", key);
  const detail = () => ui.control("tasks.get", { taskId: task.id, messageLimit: 200 });
  const recordHistory = async (name, history, extra = {}) => writeFile(containedPath(directory, join(directory, name)),
    JSON.stringify({ schemaVersion: "scr.tauri-ui-uncertain-history/v1", recordedAt: new Date().toISOString(),
      taskId: history?.task?.id ?? null, messageCount: history?.task?.messageCount ?? null,
      messagesTruncated: history?.messagesTruncated ?? null, oldestMessageSequence: history?.oldestMessageSequence ?? null,
      newestMessageSequence: history?.newestMessageSequence ?? null, messages: history?.messages ?? null,
      targetContent: content, ...extra }, null, 2) + "\n", { flag: "wx" });
  const uncertain = () => ui.read(`
    const composer=$visible('[data-testid=message-composer]'),feedback=$visible('[data-testid=message-send-feedback]');
    const input=$visible('[data-testid=message-input]'),send=$visible('[data-testid=message-send]');
    return composer?.dataset.sendState==='uncertain'&&feedback?.dataset.state==='uncertain'&&
      input?.value===arguments[0]&&!!send&&(send.disabled||send.getAttribute('aria-disabled')==='true');`, content);
  try {
    const baseline = await detail();
    await recordHistory("message-uncertain-baseline.json", baseline);
    inspectUncertainHistory(baseline, baseline, task.id, content);
    check("uncertain-fixture-baseline-has-no-user-or-target", true);
    const observeHistory = async (committed = null) => {
      const history = await detail();
      try { return { history, added: inspectUncertainHistory(baseline, history, task.id, content, committed) }; }
      catch (error) {
        await recordHistory("message-uncertain-history-failure.json", history).catch(() => { error.historyEvidenceUnavailable = true; });
        throw error;
      }
    };
    await ui.fill(testId("message-input"), content);
    await ui.pointer(testId("message-send"));
    const committed = await wait(async () => {
      return (await observeHistory()).added;
    }, "real committed message behind the lost client reply");
    await wait(uncertain, "uncertain send feedback and preserved draft");
    const committedState = await snapshot();
    check("lost-reply-is-real-commit", committedState?.calls === 1 && committedState.commits === 1 && committed.taskId === task.id);
    check("lost-reply-targets-real-request-identity-endpoint",
      committedState?.method === "sendTaskUserMessageWithAttachments" &&
      committedState.requestIds?.length === 1 && committed.requestId === committedState.requestIds[0]);
    check("uncertain-composer-disables-blind-replay", true);
    await capture("message-uncertain.png", { verification: "real-commit-then-client-rejection" });
    await ui.navigate("overview");
    await ui.pointer(entry);
    await wait(() => taskSelected(ui, task.id), "uncertain conversation reopened");
    await wait(uncertain, "uncertain state survives navigation");
    check("uncertain-state-survives-route", true);
    // Explicit checking may reconcile the known persisted result. It must never
    // call the send API again, whether it leaves the state uncertain or resolves it.
    await ui.pointer(testId("message-check-state"));
    const observed = await wait(async () => {
      const view = await readConversation(ui);
      return view.rows.find(row => row.id === committed.id && row.taskId === task.id && row.sequence === committed.sequence && row.visible && row.content === content) ?? null;
    }, "real persisted message after explicit state check");
    const interval = await ui.read("return JSON.parse(localStorage.getItem('sovereign.ui.settings.v1')??'null')?.refreshIntervalMs??null;");
    requireValue([1000, 3000, 5000, 10000].includes(interval), "The actual refresh interval is unavailable for no-replay observation.");
    const started = performance.now(), observationMs = 2 * interval + 500;
    do {
      assertActive(signal);
      const state = await snapshot(), persisted = await observeHistory(committed);
      requireValue(state?.calls === 1 && state.commits === 1 && persisted.added !== null,
        "The UI repeated a committed write during uncertain-result recovery.");
      await delay(200, undefined, { signal });
    } while (performance.now() - started < observationMs);
    const finalState = await snapshot(), final = await observeHistory(committed);
    await recordHistory("message-uncertain-final.json", final.history, { fault: finalState, baselineMessageCount: baseline.messages.length });
    check("uncertain-explicit-check-never-replays", finalState?.calls === 1 && finalState.commits === 1);
    check("uncertain-check-does-not-acknowledge", final.added?.acknowledgedAt === null);
    return { mode: "real-commit-then-client-rejection", taskId: task.id, messageId: committed.id,
      sequence: committed.sequence, baselineMessageCount: baseline.messages.length, persistedCount: final.history.messages.length,
      addedUserMessageCount: 1, sendCalls: finalState.calls, commits: finalState.commits, visiblePersistedMessage: !!observed,
      evidence: ["message-uncertain-baseline.json", "message-uncertain-final.json"],
      observationMs: Math.round(performance.now() - started), refreshIntervalsObserved: 2, nativeImeVerified: false };
  } finally {
    const restored = await ui.read(`
      const fault=window[arguments[0]];if(!fault||fault.restore()!==true)return false;
      return delete window[arguments[0]];`, key);
    requireValue(restored === true, "The owned-window fault wrapper could not be restored exactly.");
  }
}
