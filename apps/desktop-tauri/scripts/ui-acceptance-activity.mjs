import { mkdir, readFile, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { containedPath, prepare as prepareBase, readFixture, readOwner } from "./ui-acceptance-fixture.mjs";
import { requireValue, testId } from "./ui-acceptance-browser.mjs";
import { taskSelected } from "./ui-acceptance-conversation.mjs";
import { connectMcp } from "./ui-acceptance-protocol.mjs";

const HOUR = 60 * 60_000;
const ACTIVITY_FIXTURE = "activity-fixture.json";

/** Add only to the fresh, owned pre-launch database; the original 26 records stay unchanged. */
export async function prepare(context) {
  const base = await prepareBase(context);
  const owner = await readOwner(context.directory);
  requireValue(owner.runId === base.runId, "Activity preparation requires the same fresh fixture.");
  await mkdir(containedPath(context.directory, base.archiveProjectRoot), { recursive: false });
  const { TaskRegistry } = await import("../../../packages/control-plane/dist/task-registry.js");
  const registry = new TaskRegistry({ databasePath: containedPath(context.directory, join(base.userDataDirectory, "tasks.sqlite")) });
  const fixture = { schemaVersion: "scr.tauri-ui-activity-fixture/v1", runId: owner.runId, preparedAt: new Date().toISOString(), tasks: [] };
  const OriginalDate = globalThis.Date;
  try {
    for (const [name, ageHours] of [["inside", 71], ["outside", 73]]) {
      const at = Date.now() - ageHours * HOUR;
      class FixtureDate extends OriginalDate {
        constructor(...args) { super(...(args.length === 0 ? [at] : args)); }
        static now() { return at; }
      }
      globalThis.Date = FixtureDate;
      let task;
      try {
        task = registry.createTask({
          projectRoot: base.archiveProjectRoot, projectName: "Acceptance archive project",
          title: "Acceptance " + name + " 72-hour boundary", category: "testing", status: "waiting-user",
          summary: "Owned native browsing boundary; original status remains unchanged.",
          currentStep: "This is original fixture text, not built-in UI copy.",
          agentId: "ui-acceptance-recency-" + name, agentName: "Acceptance archive Agent",
        }, "ui-acceptance-fixture", base.workspaceDirectory, "agent", "ui-acceptance-recency-" + name);
      } finally { globalThis.Date = OriginalDate; }
      fixture.tasks.push({ id: task.id, ageHours, lastActivityAt: task.lastActivityAt, status: task.status });
    }
  } finally { globalThis.Date = OriginalDate; try { registry.close(); } finally { await rmdir(base.archiveProjectRoot); } }
  requireValue(fixture.tasks.length === 2 && fixture.tasks.every(task => task.status === "waiting-user"), "Activity fixture is incomplete.");
  await writeFile(containedPath(context.directory, join(context.directory, ACTIVITY_FIXTURE)), JSON.stringify(fixture, null, 2) + "\n", { flag: "wx" });
}

async function activityFixture(context) {
  const base = await readFixture(context.directory), owner = await readOwner(context.directory);
  const value = JSON.parse(await readFile(containedPath(context.directory, join(context.directory, ACTIVITY_FIXTURE)), "utf8"));
  requireValue(base.runId === owner.runId && value.schemaVersion === "scr.tauri-ui-activity-fixture/v1" && value.runId === owner.runId &&
    value.tasks?.length === 2 && value.tasks.every(task => typeof task.id === "string" && task.status === "waiting-user" &&
      Number.isFinite(Date.parse(task.lastActivityAt))) &&
    value.tasks[0].ageHours === 71 && value.tasks[1].ageHours === 73, "Activity fixture ownership or time boundary is invalid.");
  return value;
}

const ids = entries => entries.map(entry => entry.id).sort();
const sameIds = (left, right) => JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());

async function browseRows({ui, wait}) {
  return wait(() => ui.read(
    "const list=$visible('[data-testid=task-list]');return list?.getAttribute('aria-busy')==='false'?[...list.querySelectorAll('[data-testid=task-entry]')].map(e=>({id:e.dataset.taskId,status:e.dataset.recordedStatus,text:e.textContent})):null;"
  ), "actual loaded task browser rows");
}

/** Real default selection plus independent persisted timestamps, without changing the running clock. */
async function verifyRecentBrowser(context, boundary) {
  const {ui, wait, check, capture, fixture} = context;
  await ui.navigate("tasks");
  await wait(() => ui.element(testId("task-browser")), "first real Task Browser entry");
  const selected = await ui.read("const e=$visible('[data-testid=task-range-recent]');return e?.getAttribute('aria-checked')==='true'||e?.getAttribute('aria-pressed')==='true';");
  check("task-browser-default-is-recent", selected);
  const recent = await browseRows(context), recentIds = ids(recent);
  check("task-browser-72-hour-native-boundary", recentIds.includes(boundary.tasks[0].id) && !recentIds.includes(boundary.tasks[1].id) &&
    fixture.staleRunningTaskIds.every(id => !recentIds.includes(id)));
  const details = await Promise.all(boundary.tasks.map(task => ui.control("tasks.get", {taskId: task.id, messageLimit: 1})));
  check("task-browser-recency-does-not-rewrite-status", details.every(detail => detail.task.status === "waiting-user") &&
    Date.now() - Date.parse(details[0].task.lastActivityAt) < 72 * HOUR && Date.now() - Date.parse(details[1].task.lastActivityAt) > 72 * HOUR);
  await capture("task-browser-default-recent.png");
  await ui.pointer(testId("task-range-all"));
  const all = await browseRows(context), allIds = ids(all);
  check("task-browser-all-retains-old-records", boundary.tasks.every(task => allIds.includes(task.id)) &&
    fixture.staleRunningTaskIds.every(id => allIds.includes(id)) && fixture.attentionTaskIds.every(id => allIds.includes(id)));
  const stale = all.find(entry => entry.id === fixture.staleRunningTaskIds[0]);
  check("task-browser-old-running-is-presented-inactive", stale?.status === "running" && stale.text.includes("No recent activity"));
  check("task-browser-project-labels-are-short", await ui.read(
    "return $allVisible('.tasks-project-title').every(e=>!/[A-Za-z]:[\\\\/]|^[/\\\\]/.test(e.textContent.trim()));"
  ));
  await capture("task-browser-all-old-records.png");
  await ui.pointer(testId("task-range-recent"));
  return {defaultRecent: true, boundary: boundary.tasks, recentIds, allIds, recordedStatusesPreserved: true};
}

/** Pass-through read observation only. Every result comes from the real native IPC. */
export function observePlanReads(api, taskId) {
  const property = Object.getOwnPropertyDescriptor(api, "getTaskDetail");
  if (Object.isFrozen(api) || !property?.writable || typeof property.value !== "function") throw new Error("Native detail read observation is unavailable.");
  const original = property.value, calls = [];
  const wrapper = function (...args) {
    if (args[0] === taskId) {
      if (calls.length >= 64) throw new Error("Preview read observation exceeded its bound.");
      calls.push({messageLimit: args[1] ?? null});
    }
    return Reflect.apply(original, this, args);
  };
  Object.defineProperty(api, "getTaskDetail", {...property, value: wrapper});
  return {snapshot: () => calls.map(value => ({...value})), restore() {
    if (api.getTaskDetail !== wrapper) return false;
    Object.defineProperty(api, "getTaskDetail", property); return true;
  }};
}

function computedColorAlpha(value) {
  if (typeof value !== "string") return null;
  const color = value.trim();
  if (color === "transparent") return 0;
  const parsed = /^(rgba?|hsla?|color|lab|lch|oklab|oklch)\((.*)\)$/iu.exec(color);
  if (!parsed) return null;
  const slash = parsed[2].split("/"), legacy = parsed[2].split(",");
  const alpha = slash.length === 2 ? slash[1].trim() :
    slash.length === 1 ? (/^(rgba?|hsla?)$/iu.test(parsed[1]) && legacy.length === 4 ? legacy[3].trim() : "1") : null;
  if (alpha === null || !/^(?:\d+(?:\.\d*)?|\.\d+)%?$/u.test(alpha)) return null;
  const result = Number(alpha.replace(/%$/u, "")) / (alpha.endsWith("%") ? 100 : 1);
  return Number.isFinite(result) && result >= 0 && result <= 1 ? result : null;
}

export async function verifyStepPreview(context, {task, trigger, name}) {
  const {ui, wait, check, capture} = context;
  const read = () => ui.read(
    "const alpha=(" + computedColorAlpha.toString() + ");const p=$visible('[data-testid=task-step-preview]'),r=p?.closest('.sv-popover')?.getBoundingClientRect(),style=p?getComputedStyle(p.closest('.sv-popover')):null;return p?{heading:p.querySelector('header')?.textContent,steps:[...p.querySelectorAll('.tasks-preview-step')].map(e=>({title:e.querySelector('.tasks-preview-step-title')?.textContent,status:e.dataset.status})),rect:r?{left:r.left,right:r.right,top:r.top,bottom:r.bottom}:null,width:innerWidth,height:innerHeight,background:style?.backgroundColor,backgroundAlpha:alpha(style?.backgroundColor),opacity:style?Number(style.opacity):null}:null;"
  );
  await ui.hover(trigger);
  const preview = await wait(async () => {
    const value = await read();
    return value?.steps.length === task.steps.length && value.opacity === 1 ? value : null;
  }, "native hover preview of the actual plan");
  const resolved = task.steps.filter(step => step.status === "succeeded" || step.status === "skipped").length;
  check(name + "-steps-are-real", preview.steps.every((step, index) => step.title === task.steps[index].title && step.status === task.steps[index].status) &&
    preview.heading.includes(resolved + "/" + task.steps.length));
  check(name + "-preview-fits-native-viewport", preview.rect.left >= 0 && preview.rect.right <= preview.width &&
    preview.rect.top >= 0 && preview.rect.bottom <= preview.height);
  check(name + "-preview-has-opaque-surface", preview.backgroundAlpha === 1 && preview.opacity === 1);
  await ui.hover(testId("task-step-preview"));
  await new Promise(resolve => setTimeout(resolve, 220));
  check(name + "-pointer-can-enter-preview", !!await read());
  await capture(name + "-step-hover.png", {preview});
  await ui.keys(await ui.element(trigger), "\uE00C");
  await wait(() => ui.read("return !$visible('[data-testid=task-step-preview]');"), "Escape dismisses native step preview");
  check(name + "-escape-keeps-trigger-focus", await ui.read("return document.activeElement===$visible(arguments[0]);", trigger));
  return preview;
}

/** One short fixture session; the existing live fixture remains available for the full matrix. */
export async function verifyActivityExperience(context, {mcp, live, verifyBatch, verifyDisclosure}) {
  const {ui, wait, check, capture, fixture} = context;
  const boundary = await activityFixture(context), recency = await verifyRecentBrowser(context, boundary);
  const created = [], evidence = {recency}, observerKey = "__scr_native_plan_reads_" + fixture.runId;
  let observerInstalled = false, primaryError = null, replacementMcp = null, replacementTaskId = null;
  let heartbeatTimer = null, heartbeatPending = null, heartbeatFailed = false;
  try {
    for (let index = 0; index < 6; index += 1) {
      const task = await mcp.tool("tasks.create", {
        projectRoot: fixture.workspaceDirectory, projectName: "C:/acceptance/native-project-name",
        title: "Acceptance activity task " + (index + 1), category: "testing", status: "running",
        summary: "A deterministic native activity and batch fixture.",
        currentStep: "Original Agent step remains an attributed fallback",
        progressCurrent: 1, progressTotal: 4, agentId: "ui-acceptance-activity-" + index,
        agentName: "Acceptance activity Agent " + (index + 1), idempotencyKey: "ui-acceptance-activity-" + index,
        steps: [
          {id: "read", title: "Read real task state", status: "succeeded", updatedAt: new Date().toISOString()},
          {id: "check", title: "Check native task actions", status: "running", updatedAt: new Date().toISOString()},
          {id: "finish", title: "Finish owned fixture", status: "pending", updatedAt: new Date().toISOString()},
        ],
      });
      requireValue(typeof task.id === "string" && /^[a-zA-Z0-9_-]+$/u.test(task.id), "Activity fixture task ID is invalid.");
      created.push(task);
    }
    let reportTask = created.at(-1);
    const content = "The native plan now uses the three reported steps. This is deterministic acceptance text.";
    const reply = await mcp.tool("tasks.message.send", {taskId: reportTask.id, agentId: reportTask.agent.id, agentName: reportTask.agent.name, content});
    const original = reply.messages.findLast(message => message.role === "assistant" && message.content === content);
    requireValue(original?.agentId === reportTask.agent.id && original?.agentName === reportTask.agent.name, "The real fixture report identity is missing.");
    // A Task session is permanently bound to its Agent identity; handoff needs a real new session.
    replacementMcp = await connectMcp(await ui.control("connection.bundle"), context.signal);
    created[created.length - 1] = await mcp.tool("tasks.unassign", {taskId: reportTask.id, agentId: reportTask.agent.id, agentName: reportTask.agent.name});
    reportTask = await replacementMcp.tool("tasks.claim", {taskId: reportTask.id, expectedCurrentAgentId: null,
      agentId: "ui-acceptance-replacement", agentName: "Acceptance replacement Agent"});
    created[created.length - 1] = reportTask;
    replacementTaskId = reportTask.id;
    heartbeatTimer = setInterval(() => {
      if (heartbeatPending !== null) return;
      heartbeatPending = replacementMcp.tool("tasks.heartbeat", {taskId: reportTask.id, agentId: reportTask.agent.id, agentName: reportTask.agent.name})
        .catch(() => { heartbeatFailed = true; }).finally(() => { heartbeatPending = null; });
    }, 5_000);
    heartbeatTimer.unref();
    const detail = await ui.control("tasks.get", {taskId: reportTask.id, messageLimit: 1});
    check("latest-report-survives-owner-change-and-one-message-window", detail.messages.length <= 1 &&
      detail.task.latestReport?.messageId === original.id && detail.task.latestReport.agentId === original.agentId &&
      detail.task.latestReport.contentPreview === content && detail.task.agent.id !== original.agentId);
    evidence.report = {taskId: reportTask.id, messageId: original.id, sequence: original.sequence,
      originalAgentId: original.agentId, currentAgentId: reportTask.agent.id, createdAt: original.createdAt};
    observerInstalled = await ui.read(
      "if(Object.hasOwn(window,arguments[0]))return false;Object.defineProperty(window,arguments[0],{value:(" + observePlanReads.toString() +
      ")(window.sovereign,arguments[1]),configurable:true});return true;", observerKey, reportTask.id);
    requireValue(observerInstalled, "The owned pass-through plan observer was not installed.");
    await ui.navigate("overview");
    const entry = testId("overview-live-tasks") + " " + testId("task-entry") + '[data-task-id="' + reportTask.id + '"]';
    await wait(() => ui.element(entry), "latest actual activity report card");
    const activeIds = [live.id, ...created.map(task => task.id)];
    const snapshot = await ui.control("tasks.snapshot", {offset: 0, limit: 64});
    const snapshotTasks = snapshot.projects.flatMap(project => project.tasks);
    requireValue(snapshot.schemaVersion === "scr.task-workspace/v1" && snapshot.offset === 0 && snapshot.nextOffset === null &&
      snapshotTasks.length === snapshot.totalTaskCount && new Set(snapshotTasks.map(task => task.id)).size === snapshotTasks.length,
      "Activity counts require one complete, unique native task snapshot.");
    // Home counts current work; the persistent Sidebar also counts completed formal conversations.
    // Sidebar navigation contains every formal conversation, independently of Home's five-row activity preview.
    const conversationIds = snapshotTasks.filter(task => task.source !== "inferred").map(task => task.id);
    const completedConversationIds = snapshotTasks.filter(task => task.source !== "inferred" &&
      (task.status === "succeeded" || task.status === "cancelled")).map(task => task.id);
    const knownFormalIds = [...fixture.staleRunningTaskIds, ...fixture.attentionTaskIds, fixture.historyTaskId,
      ...boundary.tasks.map(task => task.id), ...activeIds];
    requireValue(knownFormalIds.every(id => conversationIds.includes(id)), "The native snapshot lost an owned formal fixture.");
    const readNavigation = () => ui.read(
      "const h=$visible('[data-testid=overview-current-count]'),s=$visible('[data-testid=sidebar-current-count]');return {home:Number(h?.dataset.count),sidebar:Number(s?.dataset.count),shown:$allVisible('[data-testid=overview-live-tasks] [data-testid=task-entry]').map(e=>e.dataset.taskId),sidebarIds:$allVisible('[data-testid=sidebar-live-tasks] [data-testid=task-entry]').map(e=>e.dataset.taskId),sidebarAttention:!!$visible('[data-testid=sidebar-attention-link]'),homeAttention:Number($visible('[data-testid=overview-attention-count]')?.dataset.count)};");
    const countsMatch = value => value?.home === activeIds.length && value.sidebar === conversationIds.length;
    const overview = await wait(async () => {
      const value = await readNavigation();
      return countsMatch(value) && value.sidebarIds.includes(live.id) ? value : null;
    }, "Home current-work and complete Sidebar formal-conversation counts");
    check("activity-counts-include-selected-conversation", countsMatch(overview) && overview.sidebarIds.includes(live.id));
    check("activity-persistent-conversations-include-completed-history", completedConversationIds.includes(fixture.historyTaskId) &&
      overview.sidebar > overview.home);
    check("activity-home-preview-and-complete-sidebar-without-duplicates", overview.shown.length === 5 && overview.sidebarIds.length === conversationIds.length &&
      new Set(overview.shown).size === 5 && new Set(overview.sidebarIds).size === conversationIds.length &&
      overview.shown.every(id => activeIds.includes(id)) && overview.sidebarIds.every(id => conversationIds.includes(id)) &&
      await ui.read("return !$visible('[data-testid=sidebar-attention-tasks]');"));
    check("activity-attention-is-recent-and-home-only", !overview.sidebarAttention && overview.homeAttention === 1);
    // Home is polled, so the handoff reaches the row a few seconds after the claim; read once it shows the new owner.
    const reportView = await wait(async () => {
      const view = await ui.read(
        "const e=$visible(arguments[0]),c=e?.closest('.tasks-row-card'),r=c?.querySelector('[data-source=report]');return {content:r?.querySelector('.tasks-latest-report-content')?.textContent,attribution:r?.querySelector('.tasks-latest-report-attribution')?.textContent,messageId:r?.dataset.messageId,owner:c?.querySelector('.tasks-row-owner')?.textContent,footer:c?.querySelector('.tasks-row-context')?.textContent};", entry);
      return typeof view?.owner === "string" && view.owner.includes(reportTask.agent.name) ? view : null;
    }, "Home row shows the current owner after the handoff");
    check("activity-shows-original-report-author-not-owner", reportView.content === content && reportView.messageId === original.id &&
      reportView.attribution.includes(original.agentName) && !reportView.attribution.includes(reportTask.agent.name) &&
      reportView.owner.includes(reportTask.agent.name) && reportView.footer.includes("No new report"));
    check("activity-report-time-is-not-future", !/\bin \d|后/u.test(reportView.attribution));
    check("activity-preview-does-not-prefetch-unopened-task", (await ui.read("return window[arguments[0]].snapshot();", observerKey)).length === 0);
    const trigger = '.tasks-row-card:has(' + entry.split(" ").at(-1) + ') [data-testid=task-step-preview-trigger]';
    evidence.preview = await verifyStepPreview(context, {task: detail.task, trigger, name: "activity"});
    const reads = await ui.read("return window[arguments[0]].snapshot();", observerKey);
    check("activity-preview-uses-independent-one-message-read", reads.length === 1 && reads[0].messageLimit === 1);
    await ui.keys(await ui.element(entry), "\uE004");
    await wait(() => ui.read("return document.activeElement===$visible(arguments[0])&&!!$visible('[data-testid=task-step-preview]');", trigger),
      "native Tab focuses the sibling step trigger and opens its preview");
    check("activity-preview-opens-with-keyboard-focus", true);
    await ui.key("\uE00C");
    await wait(() => ui.read("return !$visible('[data-testid=task-step-preview]');"), "keyboard Escape closes the preview");
    await ui.pointer(trigger);
    await wait(() => taskSelected(ui, reportTask.id), "step click opens the exact task");
    await wait(() => ui.element(testId("task-inspector")), "step click opens the actual plan");
    check("activity-step-click-opens-real-plan", true);
    await ui.pointer(testId("task-inspector-close"));
    await ui.navigate("overview");
    const anchoredNavigation = await wait(async () => {
      const value = await readNavigation();
      return countsMatch(value) && value.sidebarIds.includes(reportTask.id) ? value : null;
    }, "Changing the selected conversation preserves both complete count populations");
    check("activity-selection-keeps-counts-and-complete-sidebar", anchoredNavigation.home === overview.home &&
      anchoredNavigation.sidebar === overview.sidebar && anchoredNavigation.sidebarIds.includes(reportTask.id) &&
      anchoredNavigation.sidebarIds.length === conversationIds.length && new Set(anchoredNavigation.sidebarIds).size === conversationIds.length &&
      anchoredNavigation.sidebarIds.every(id => conversationIds.includes(id)));
    evidence.countScope = {currentTaskIds: activeIds, formalConversationIds: conversationIds, completedConversationIds,
      snapshotRevision: snapshot.revision, snapshotTotal: snapshot.totalTaskCount,
      selectedBefore: live.id, selectedAfter: reportTask.id, afterSelection: anchoredNavigation};
    const more = await ui.read(
      "return $allVisible('[data-testid=overview-live-tasks] button').find(e=>e.dataset.testid!=='task-entry'&&e.dataset.testid!=='task-step-preview-trigger')??null;");
    requireValue(more, "Activity overflow requires an explicit real entry.");
    await ui.pointer(more);
    await wait(() => ui.element(testId("task-browser")), "all current tasks through the overflow entry");
    const currentRows = await browseRows(context);
    check("activity-overflow-entry-retains-every-task", sameIds(ids(currentRows), activeIds));
    await ui.navigate("overview");
    const homeAttention=await ui.read("return $visible('[data-testid=overview-attention-count]')?.closest('section')?.querySelector('[data-testid=task-entry]')?.dataset.taskId;");
    check("activity-attention-entry-matches-count",overview.homeAttention===1 && homeAttention===boundary.tasks[0].id);
    await ui.navigate("overview");
    check("activity-old-records-have-one-backlog-entry", await ui.read(
      "return !!$visible('[data-testid=overview-backlog]')&&!!$visible('[data-testid=overview-offline-tasks]')&&arguments[0].every(id=>!$allVisible('[data-testid=overview-page] [data-testid=task-entry]').some(e=>e.dataset.taskId===id));",
      [...fixture.staleRunningTaskIds, ...fixture.attentionTaskIds, boundary.tasks[1].id]));
    await capture("activity-shared-counts-reports.png", {overview, report: evidence.report});
    evidence.overview = overview;
    evidence.disclosure = await verifyDisclosure(context);
    evidence.batch = await verifyBatch(context, {tasks: created, activeTaskIds: activeIds});
    return evidence;
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
    if (heartbeatPending !== null) await heartbeatPending;
    const finished = [], cleanupErrors = [];
    const cleanup = async (stage, action) => {
      try { await action(); }
      catch (error) { cleanupErrors.push({stage, code: /^[A-Z0-9_]{1,80}$/u.test(error?.code ?? "") ? error.code : "ACCEPTANCE_CLEANUP_FAILED"}); }
    };
    if (heartbeatFailed) cleanupErrors.push({stage: "replacement-heartbeat", code: "ACCEPTANCE_MCP_TOOL_REJECTED"});
    if (observerInstalled) await cleanup("restore-plan-observer", async () => requireValue(await ui.read(
      "const o=window[arguments[0]];return o?.restore()===true&&delete window[arguments[0]];", observerKey), "Plan read observer was not restored."));
    for (const task of created) await cleanup("finish-owned-task", async () => {
      requireValue(task.agent.id !== null, "A failed handoff left its owned fixture unassigned.");
      const client = task.id === replacementTaskId ? replacementMcp : mcp;
      const value = await client.tool("tasks.update", {taskId: task.id, agentId: task.agent.id, agentName: task.agent.name,
        status: "succeeded", currentStep: "Owned native activity verification finished"});
      requireValue(value.id === task.id && value.status === "succeeded", "Owned activity completion was not confirmed.");
      finished.push(value.id);
    });
    if (replacementMcp !== null) await cleanup("close-replacement-session", () => replacementMcp.close());
    await cleanup("restore-original-conversation", async () => {
      await ui.navigate("overview");
      const home = testId("overview-live-tasks") + " " + testId("task-entry") + '[data-task-id="' + live.id + '"]';
      await wait(() => ui.element(home), "original live fixture after activity cleanup");
      await ui.pointer(home);
      await wait(() => taskSelected(ui, live.id), "original conversation restored after activity verification");
    });
    evidence.fixtureCleanup = {finishedTaskIds: finished, originalTaskRetained: live.id,
      replacementUsedDistinctSession: replacementTaskId !== null, primaryFailurePreserved: primaryError !== null, cleanupErrors};
    await cleanup("write-cleanup-receipt", () => writeFile(
      containedPath(context.directory, join(context.directory, "activity-cleanup.json")),
      JSON.stringify(evidence.fixtureCleanup, null, 2) + "\n", {flag: "wx"}));
    if (cleanupErrors.length > 0 && primaryError === null) throw new Error("Activity fixture cleanup failed: " +
      cleanupErrors.map(error => error.stage + "/" + error.code).join(", ") + ".");
  }
}

/** Passive frame observation, paired with the existing real HWND before/after checks. */
export async function observeModeBeforeResize(context, name, action) {
  const {ui, wait, check, fixture} = context;
  const key = "__scr_mode_order_" + fixture.runId;
  await ui.read(
    "if(Object.hasOwn(window,arguments[0]))throw Error('Mode observer already exists');const state={frames:[],handle:0,stopped:false};const read=()=>({mode:document.querySelector('[data-testid=app-root]')?.dataset.uiMode,width:innerWidth,height:innerHeight});state.frames.push(read());const tick=()=>{if(state.stopped)return;state.frames.push(read());if(state.frames.length<600)state.handle=requestAnimationFrame(tick);};state.handle=requestAnimationFrame(tick);Object.defineProperty(window,arguments[0],{value:state,configurable:true});", key);
  let frames;
  try {
    await action();
    await wait(() => ui.read("const s=window[arguments[0]];return s.frames.length>=12&&s.frames.at(-1).mode==='simple'&&s.frames.some(f=>f.width<s.frames[0].width-1||f.height<s.frames[0].height-1);", key),
      "Companion layout after real native mode action");
  } finally {
    frames = await ui.read("const s=window[arguments[0]];s.stopped=true;cancelAnimationFrame(s.handle);const result=s.frames;delete window[arguments[0]];return result;", key);
  }
  requireValue(frames.length > 1 && frames[0].mode === "full", "Mode ordering requires a real full-to-Companion transition.");
  const reduced = frames.filter(frame => frame.width < frames[0].width - 1 || frame.height < frames[0].height - 1);
  check(name + "-companion-layout-before-resize", reduced.length > 0 && reduced.every(frame => frame.mode === "simple"));
  return {frames, sampling: "owned-WebView-requestAnimationFrame", nativePixelFlickerVerified: false};
}
