import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

function installFrameObservation(key) {
  if (Object.hasOwn(window, key)) throw new Error("Acceptance frame observer already exists.");
  const startedAt = performance.now(), aliases = new Map(), unknownStatuses = new Map(), tracks = new Map();
  const reports = [], anomalies = [], transitions = [];
  const totals = { samples: 0, visibleSamples: 0, hiddenSamples: 0, contentAnchorSamples: 0,
    loadingIndicatorSamples: 0, blankCandidateSamples: 0, horizontalOverflowSamples: 0,
    inactivePanelLayoutSamples: 0, pendingSamples: 0, pendingElementSamples: 0,
    disabledSamples: 0, disabledElementSamples: 0, statusSamples: 0, statusElementSamples: 0,
    alertSamples: 0, alertElementSamples: 0, busyControlSamples: 0, busyDisabledControlSamples: 0,
    observerErrors: 0, maxHorizontalOverflowPx: 0, maxSamplingCostMs: 0 };
  const intervals = { count: 0, totalMs: 0, minMs: null, maxMs: 0, over50Ms: 0, over250Ms: 0 };
  const longestBlank = { samples: 0, observedSpanMs: 0 };
  let frameId = 0, lastAt = null, blankStart = null, blankSamples = 0, quiet = null, stopped = false;
  let boxes = new Map(), styles = new Map();
  const choose = (value, allowed) => allowed.includes(value) ? value : "unknown";
  const compact = value => Array.isArray(value) && value.length > 24
    ? { count: value.length, first: value.slice(0, 24), truncated: true } : value;
  const style = element => {
    if (!styles.has(element)) styles.set(element, getComputedStyle(element));
    return styles.get(element);
  };
  // Inert controls may still paint. Do not use the interaction helper's inert filter here.
  const layoutBox = element => {
    if (!element || !element.isConnected) return null;
    if (!boxes.has(element)) {
      const rect = element.getBoundingClientRect(), css = style(element);
      boxes.set(element, rect.width > 1 && rect.height > 1 && css.display !== "none"
        && css.visibility !== "hidden" && css.visibility !== "collapse" ? rect : null);
    }
    return boxes.get(element);
  };
  const visibleBox = element => {
    const rect = layoutBox(element);
    if (!rect) return false;
    let left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
    let top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
    for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
      const css = style(ancestor), bounds = layoutBox(ancestor);
      if (!bounds || Number(css.opacity) === 0) return false;
      if (/auto|scroll|hidden|clip/u.test(css.overflowX)) { left = Math.max(left, bounds.left); right = Math.min(right, bounds.right); }
      if (/auto|scroll|hidden|clip/u.test(css.overflowY)) { top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom); }
    }
    return right - left > 1 && bottom - top > 1;
  };
  const visible = (selector, root = document) => [...root.querySelectorAll(selector)].filter(visibleBox);
  const alias = id => {
    if (!aliases.has(id) && aliases.size < 512) aliases.set(id, `task-${aliases.size + 1}`);
    return aliases.get(id) ?? "task-limit-exceeded";
  };
  // Only public status labels enter semantic records. Unknown text gets an opaque local alias.
  const statusLabels = [
    ["not-installed", "Connector not installed", "连接器未安装"], ["missing", "Connector missing", "连接器缺失"],
    ["circuit-open", "Route circuit open", "线路已熔断"], ["attention", "Connection needs attention", "连接需要处理"],
    ["retry-scheduled", "Route retry scheduled", "已安排重连"], ["connector-error", "Connector error", "连接器出错"],
    ["trust-required", "Connector trust required", "需要信任连接器"], ["not-configured", "Not configured", "未配置"],
    ["key-missing", "Runtime key missing", "缺少运行时密钥"], ["tunnel-ready", "Tunnel ready", "隧道就绪"],
    ["starting", "Starting…", "正在启动…"], ["connecting", "Connecting…", "正在连接…"],
    ["stopping", "Stopping…", "正在停止…"], ["stopped", "Stopped", "已停止"],
    ["host-offline", "Local runtime offline", "本机运行时未运行"], ["checking", "Checking…", "正在检查…"],
    ["unavailable", "Status unavailable", "状态读不到"], ["saved", "Saved", "已保存"],
    ["listening", "Listening locally", "本机监听中"], ["attention", "Needs attention", "需要处理"],
    ["setup-required", "Setup required", "需要设置"], ["running", "Running", "运行中"], ["error", "Error", "出错"],
    ["connected", "Connected", "已连接"], ["ready", "Ready", "已就绪"],
    ["runtime-stopped", "Runtime stopped", "运行时未运行"], ["runtime-error", "Runtime error", "运行时出错"],
    ["not-connected", "Not connected", "未连接"],
  ];
  const semanticStatus = element => {
    if (!element || !visibleBox(element)) return "absent";
    const text = element.textContent.trim().split(" · ")[0];
    const known = statusLabels.find(([, en, zh]) => text === en || text === zh);
    if (known) return known[0];
    if (!unknownStatuses.has(text) && unknownStatuses.size < 32) unknownStatuses.set(text, `unmapped-status-${unknownStatuses.size + 1}`);
    return unknownStatuses.get(text) ?? "unmapped-status-limit";
  };
  // TaskRow renders owner + work state, not Agent presence. Never interpret the owner as a state.
  // Agent online evidence is checked independently through Task API boundaries and each real heartbeat.
  const renderedTaskState = row => {
    const context = row.closest(".tasks-activity-card")?.querySelector(".tasks-row-context");
    const labels = context?.querySelectorAll(":scope > .tasks-row-owner + span");
    const state = labels?.length === 1 ? labels[0] : null;
    if (!state || !visibleBox(context) || !visibleBox(state)) return "absent";
    const text = state.textContent.trim();
    const states = [
      ["queued", "Queued", "排队中"], ["planning", "Planning", "规划中"],
      ["running", "Running", "运行中"], ["waiting-user", "Waiting for you", "等你回复"],
      ["blocked", "Blocked", "已阻塞"], ["succeeded", "Completed", "已完成"],
      ["failed", "Failed", "失败"], ["cancelled", "Cancelled", "已取消"],
      ["owner-report-pending", "No new report from the current Agent", "接管后尚无新报告"],
    ];
    return states.find(([, en, zh]) => text === en || text === zh)?.[0] ?? "unknown";
  };
  const newTrack = (value, now) => ({ initial: compact(value), current: value, signature: JSON.stringify(value),
    since: now, previous: null, changes: 0, returnsToPrevious: 0, contentToLoading: 0,
    nonEmptyToEmpty: 0, reorders: 0, shortestDwellMs: null, longestReturnAwayMs: 0 });
  const updateTrack = (collection, name, value, now, events) => {
    let track = collection.get(name);
    if (!track) { collection.set(name, newTrack(value, now)); return; }
    const signature = JSON.stringify(value);
    if (signature === track.signature) return;
    const dwellMs = now - track.since;
    track.changes += 1;
    track.shortestDwellMs = Math.min(track.shortestDwellMs ?? dwellMs, dwellMs);
    if (track.current === "content" && value === "loading") track.contentToLoading += 1;
    if (Array.isArray(value) && value.every(item => typeof item === "string") && Array.isArray(track.current)) {
      if (track.current.length > 0 && value.length === 0) track.nonEmptyToEmpty += 1;
      if (value.length > 1 && JSON.stringify([...value].sort()) === JSON.stringify([...track.current].sort())) track.reorders += 1;
    }
    const returned = track.previous?.signature === signature;
    if (returned) { track.returnsToPrevious += 1; track.longestReturnAwayMs = Math.max(track.longestReturnAwayMs, dwellMs); }
    if (events.length < 24) events.push({ atMs: Math.round(now - startedAt), channel: name,
      from: compact(track.current), to: compact(value), dwellMs: Math.round(dwellMs), returnedToPrevious: returned });
    track.previous = { signature: track.signature };
    track.current = value; track.signature = signature; track.since = now;
  };
  const track = (name, value, now) => {
    updateTrack(tracks, name, value, now, transitions);
    if (quiet) updateTrack(quiet.tracks, name, value, now, quiet.transitions);
  };
  const trackSummary = (collection, elapsedMs) => Object.fromEntries([...collection].map(([name, entry]) => [name, {
    initial: entry.initial, final: compact(entry.current), changes: entry.changes,
    changesPerSecond: elapsedMs > 0 ? entry.changes * 1000 / elapsedMs : 0,
    returnsToPrevious: entry.returnsToPrevious, contentToLoading: entry.contentToLoading,
    nonEmptyToEmpty: entry.nonEmptyToEmpty, reorders: entry.reorders,
    shortestDwellMs: entry.shortestDwellMs === null ? null : Math.round(entry.shortestDwellMs),
    longestReturnAwayMs: Math.round(entry.longestReturnAwayMs),
  }]));
  const anomaly = (kind, now, state, details = {}) => {
    if (anomalies.length < 16 && !anomalies.some(item => item.kind === kind && item.route === state.route && item.mode === state.mode))
      anomalies.push({ kind, atMs: Math.round(now - startedAt), ...state, ...details });
  };
  const sample = now => {
    const costStart = performance.now();
    boxes = new Map(); styles = new Map();
    totals.samples += 1;
    if (lastAt !== null) {
      const interval = now - lastAt; intervals.count += 1; intervals.totalMs += interval;
      intervals.minMs = Math.min(intervals.minMs ?? interval, interval); intervals.maxMs = Math.max(intervals.maxMs, interval);
      if (interval > 50) intervals.over50Ms += 1;
      if (interval > 250) intervals.over250Ms += 1;
    }
    lastAt = now;
    if (quiet) { quiet.samples += 1; quiet.firstAt ??= now; quiet.lastAt = now; }
    try {
      const root = document.querySelector("[data-testid=app-root]"), route = document.querySelector("[data-testid=route-content]");
      const state = {
        mode: choose(root?.dataset.uiMode, ["full", "simple"]),
        route: choose(route?.dataset.route, ["overview", "tasks", "approvals", "settings", "terminal", "python", "browser", "computer", "workflows"]),
        theme: choose(document.documentElement.dataset.theme, ["light", "dark"]),
        language: choose(document.documentElement.lang, ["en", "zh-CN"]),
        devicePixelRatio, width: innerWidth, height: innerHeight,
      };
      track("view", state, now);
      if (document.visibilityState !== "visible") {
        totals.hiddenSamples += 1; if (quiet) quiet.hiddenSamples += 1;
        blankStart = null; blankSamples = 0; return;
      }
      totals.visibleSamples += 1;
      const loading = route ? visible(".sv-skeleton-line,.sv-spinner", route).length : 0;
      const content = !!route && [...route.querySelectorAll("h1,h2,h3,p,button,label,[role=status],[role=alert],.tasks-row-title")]
        .some(element => element.textContent.trim().length > 0 && visibleBox(element));
      const blank = !visibleBox(root) || !visibleBox(route) || (!content && loading === 0);
      if (content) totals.contentAnchorSamples += 1;
      if (loading > 0) totals.loadingIndicatorSamples += 1;
      if (blank) {
        totals.blankCandidateSamples += 1; blankStart ??= now; blankSamples += 1;
        longestBlank.samples = Math.max(longestBlank.samples, blankSamples);
        longestBlank.observedSpanMs = Math.max(longestBlank.observedSpanMs, now - blankStart);
        anomaly("no-visible-content-or-loading-anchor", now, state);
      } else { blankStart = null; blankSamples = 0; }
      const overflow = Math.max(0, ...[document.documentElement, document.body, root, route].filter(Boolean)
        .map(element => element.scrollWidth - element.clientWidth));
      totals.maxHorizontalOverflowPx = Math.max(totals.maxHorizontalOverflowPx, overflow);
      if (overflow > 2) { totals.horizontalOverflowSamples += 1; anomaly("horizontal-overflow", now, state, { overflowPx: overflow }); }
      const inactivePanels = [...document.querySelectorAll('.sv-tabpanel[data-inert="true"]')].filter(layoutBox).length;
      if (inactivePanels > 0) { totals.inactivePanelLayoutSamples += 1; anomaly("inactive-panel-has-layout", now, state, { count: inactivePanels }); }
      for (const [name, selector] of [["pending", '[aria-busy="true"],[data-busy="true"],[data-pending="true"]'],
        ["disabled", ':disabled,[aria-disabled="true"]'], ["status", '[role="status"]'], ["alert", '[role="alert"]']]) {
        const elements = visible(selector);
        if (elements.length > 0) totals[`${name}Samples`] += 1;
        totals[`${name}ElementSamples`] += elements.length;
        if (name === "pending") for (const element of elements) {
          if (!element.matches('button,input,textarea,[role=button],[role=combobox]')) continue;
          totals.busyControlSamples += 1;
          if (element.matches(':disabled,[aria-disabled="true"]')) totals.busyDisabledControlSamples += 1;
        }
      }
      for (const [name, selector] of [["overview", "[data-testid=overview-live-tasks]"],
        ["browser", "[data-testid=task-list]"], ["sidebar", ".shell-sidebar"]]) {
        const list = document.querySelector(selector), present = !!layoutBox(list);
        const rows = present ? [...list.querySelectorAll("[data-testid=task-entry]")].filter(layoutBox) : [];
        const ids = rows.slice(0, 256).map(row => alias(row.dataset.taskId));
        if (quiet?.controlledIds.length === 2 && name === "overview") {
          const pair = rows.filter(row => quiet.controlledIds.includes(row.dataset.taskId));
          quiet.pairSamples += 1;
          if (pair.length !== 2) quiet.pairMissingSamples += 1;
          if (pair.length === 2 && pair.every(row => row.dataset.recordedStatus === "running" && renderedTaskState(row) === "running")) quiet.pairRenderedRunningSamples += 1;
          track("controlled-pair.order", pair.map(row => alias(row.dataset.taskId)), now);
        }
        const loadingList = present && visible(".sv-skeleton-line", list).length > 0;
        track(`list.${name}.order`, ids, now);
        track(`list.${name}.presentation`, !present ? "absent" : loadingList ? "loading" : ids.length ? "content" : "empty", now);
        const states = rows.slice(0, 256).map(row => ({
          id: alias(row.dataset.taskId),
          state: choose(row.dataset.state, ["queued", "planning", "running", "waiting-user", "blocked", "failed", "succeeded", "cancelled", "follow-up-pending", "observed-activity", "activity-ended"]),
          recorded: choose(row.dataset.recordedStatus, ["queued", "planning", "running", "waiting-user", "blocked", "failed", "succeeded", "cancelled"]),
          renderedWorkState: renderedTaskState(row),
        }));
        track(`list.${name}.states`, states, now);
        if (quiet && present && ids.length > 0) quiet.nonEmptyListSamples[name] = (quiet.nonEmptyListSamples[name] ?? 0) + 1;
      }
      track("connection.band", semanticStatus(document.querySelector("[data-testid=connection-status] .connections-status-label")), now);
      for (const provider of ["chatgpt", "gemini", "host"]) {
        const row = visible(`[data-connection="${provider}"] .connections-row-text`)[0]
          ?? visible(`[data-connection-config="${provider}"] .connections-compact-status`)[0];
        track(`connection.${provider}`, semanticStatus(row), now);
      }
    } catch {
      totals.observerErrors += 1;
      if (anomalies.length < 16) anomalies.push({ kind: "observer-read-error", atMs: Math.round(now - startedAt) });
    } finally {
      totals.maxSamplingCostMs = Math.max(totals.maxSamplingCostMs, performance.now() - costStart);
      if (!stopped) frameId = requestAnimationFrame(sample);
    }
  };
  const onInput = event => { if (quiet && event.isTrusted) quiet.trustedInputEvents += 1; };
  const inputTypes = ["pointerdown", "keydown", "wheel"];
  for (const type of inputTypes) document.addEventListener(type, onInput, { capture: true, passive: true });
  const finishQuiet = interrupted => {
    if (!quiet) return null;
    const elapsedMs = performance.now() - quiet.startedAt, sampledSpanMs = Math.max(0, (quiet.lastAt ?? 0) - (quiet.firstAt ?? 0));
    const result = { label: quiet.label, interrupted, configuredRefreshIntervalMs: quiet.periodMs,
      requestedWindowMs: quiet.windowMs, elapsedMs: Math.round(elapsedMs), sampledSpanMs: Math.round(sampledSpanMs),
      coveredConfiguredIntervals: sampledSpanMs / quiet.periodMs, actualQueryCompletionsMeasured: false,
      samples: quiet.samples, hiddenSamples: quiet.hiddenSamples, trustedInputEvents: quiet.trustedInputEvents,
      nonEmptyListSamples: quiet.nonEmptyListSamples,
      controlledPair: { aliases: quiet.controlledAliases, samples: quiet.pairSamples, missingSamples: quiet.pairMissingSamples, renderedRunningSamples: quiet.pairRenderedRunningSamples }, channels: trackSummary(quiet.tracks, elapsedMs), transitions: quiet.transitions };
    reports.push(result); quiet = null; return result;
  };
  Object.defineProperty(window, key, { configurable: true, value: {
    beginQuiet(label, controlledIds = []) {
      if (quiet || !["overview", "task-browser"].includes(label)) throw new Error("Acceptance quiet observation is invalid.");
      const periodMs = JSON.parse(localStorage.getItem("sovereign.ui.settings.v1") ?? "null")?.refreshIntervalMs;
      if (![1000, 3000, 5000, 10000].includes(periodMs)) throw new Error("Saved refresh interval is unavailable.");
      if (controlledIds.length !== 0 && (controlledIds.length !== 2 || controlledIds.some(id => typeof id !== "string"))) throw new Error("Controlled task identity is invalid.");
      quiet = { label, controlledIds, controlledAliases: controlledIds.map(alias), pairSamples: 0, pairMissingSamples: 0, pairRenderedRunningSamples: 0,
        periodMs, windowMs: periodMs * 4 + 1000, startedAt: performance.now(),
        firstAt: null, lastAt: null, samples: 0, hiddenSamples: 0, trustedInputEvents: 0,
        tracks: new Map(), transitions: [], nonEmptyListSamples: {} };
      return { configuredRefreshIntervalMs: periodMs, windowMs: quiet.windowMs };
    },
    finishQuiet: () => finishQuiet(false),
    stop() {
      stopped = true; cancelAnimationFrame(frameId);
      for (const type of inputTypes) document.removeEventListener(type, onInput, true);
      finishQuiet(true);
      const elapsedMs = performance.now() - startedAt;
      const result = { schemaVersion: "scr.ui-frame-observation/v1", available: true,
        nativePixelFlickerVerified: false, assessment: "observations-require-review",
        scope: "Read-only DOM samples during real W3C interactions; not compositor pixels or proof of query completions.",
        textPolicy: "No task titles, message bodies, input values, private paths or credentials; task IDs are local anonymous aliases.",
        elapsedMs: Math.round(elapsedMs), ...totals,
        intervals: { count: intervals.count, minMs: intervals.minMs, maxMs: intervals.maxMs,
          meanMs: intervals.count ? intervals.totalMs / intervals.count : null, over50Ms: intervals.over50Ms, over250Ms: intervals.over250Ms },
        longestBlankRun: { samples: longestBlank.samples, observedSpanMs: Math.round(longestBlank.observedSpanMs) },
        channels: trackSummary(tracks, elapsedMs), transitions, quietWindows: reports, anomalies,
        unmappedStatusCount: unknownStatuses.size, removed: true };
      delete window[key]; aliases.clear(); unknownStatuses.clear(); return result;
    },
  } });
  frameId = requestAnimationFrame(sample);
  return { started: true };
}

/** Rendered work state and authoritative Agent presence are independent acceptance evidence. */
export function evaluateControlledHeartbeatOrder({ observed, beforePair, afterPair, heartbeatFixture, heartbeatRecords, configuredRefreshIntervalMs }) {
  const order = observed.channels["controlled-pair.order"], reasons = [], pair = [...beforePair, ...afterPair];
  if (observed.coveredConfiguredIntervals < 3 || observed.hiddenSamples > 0 || observed.trustedInputEvents > 0) reasons.push("stationary-visible-period-coverage");
  if (observed.controlledPair.samples === 0 || observed.controlledPair.missingSamples > 0 || observed.controlledPair.renderedRunningSamples !== observed.controlledPair.samples) reasons.push("controlled-pair-not-continuously-rendered-running");
  if (pair.some(task => !task || task.status !== "running" || task.lastActivityAt !== heartbeatFixture.businessActivityBaseline.find(item => item.taskId === task.id)?.lastActivityAt)) reasons.push("controlled-pair-api-business-boundary");
  if (pair.some(task => !task || task.agent.presence !== "online")) reasons.push("controlled-pair-api-not-online-at-bounds");
  if (!observed.taskBoundaryComparison.sameTaskIds || observed.taskBoundaryComparison.semanticChanges > 0) reasons.push("business-data-changed");
  if (heartbeatRecords.length !== 4 || heartbeatRecords.some(record => record.failed || record.businessUnchanged !== true || record.heartbeatAtChanged !== true || record.updatedAtChanged !== false || !record.lastActivityAtUnchanged || !record.online || !record.withinOnlineWindow)) reasons.push("heartbeat-api-fixture-contract");
  if (!order || order.changes > 0) reasons.push("heartbeat-only-relative-order-changed");
  if (Object.entries(observed.channels).some(([name, channel]) => name.startsWith("connection.") && channel.returnsToPrevious > 0)) reasons.push("connection-status-returned-without-input");
  if (observed.channels["list.overview.presentation"]?.contentToLoading > 0) reasons.push("loaded-list-returned-to-loading");
  return { passed: reasons.length === 0, reasons,
    renderedStateSource: "visible-activity-footer-work-state",
    agentPresenceSource: "task-api-boundaries-and-each-controlled-heartbeat", continuouslyObservedAgentPresence: false,
    onlineAfterMs: heartbeatFixture.onlineAfterMs, plannedPerTaskGapMs: 2 * configuredRefreshIntervalMs,
    sameBusinessDataAtBounds: observed.taskBoundaryComparison.semanticChanges === 0,
    heartbeatRecords, pairOrderChanges: order?.changes ?? null, pairReturnsToPrevious: order?.returnsToPrevious ?? null };
}

/** This helper observes only. It never changes DOM, styles, application APIs or user settings. */
export async function startFrameObservation(driver) {
  const key = "__sovereignAcceptanceFrames_" + randomUUID().replaceAll("-", "");
  const installed = await driver.command("/execute/sync", "POST", {
    script: "(" + installFrameObservation.toString() + ")(arguments[0]); return {started:true};", args: [key],
  });
  if (installed?.started !== true) throw new Error("Acceptance frame observation could not start.");
  let result = null;
  const completedQuietWindows = [], controlledHeartbeatWindows = [];
  const call = (method, args = []) => driver.command("/execute/sync", "POST", {
    script: "const observer=window[arguments[0]]; if(!observer) return null; return observer[arguments[1]](...arguments[2]);",
    args: [key, method, args],
  });
  return {
    async observeQuiet(label, { signal, readRuntimeState, readTaskSnapshot, heartbeatFixture }) {
      const before = await readRuntimeState(), beforeTasks = await readTaskSnapshot();
      const window = await call("beginQuiet", [label, heartbeatFixture?.taskIds ?? []]);
      if (!window) throw new Error("Acceptance quiet observer is unavailable.");
      const heartbeatRecords = [], windowStarted = performance.now();
      if (heartbeatFixture) {
        controlledHeartbeatWindows.push({ label, onlineAfterMs: heartbeatFixture.onlineAfterMs, heartbeatRecords });
        for (let round = 0; round < 4; round += 1) {
          await delay(Math.max(0, (round + 1) * window.configuredRefreshIntervalMs - (performance.now() - windowStarted)), undefined, { signal });
          try { heartbeatRecords.push({ round: round + 1, atMs: Math.round(performance.now() - windowStarted), ...await heartbeatFixture.heartbeat(round % 2) }); }
          catch { heartbeatRecords.push({ round: round + 1, atMs: Math.round(performance.now() - windowStarted), target: round % 2 === 0 ? "A" : "B", failed: true }); }
        }
      }
      await delay(Math.max(0, window.windowMs - (performance.now() - windowStarted)), undefined, { signal });
      const observed = await call("finishQuiet");
      const after = await readRuntimeState(), afterTasks = await readTaskSnapshot();
      if (!observed) throw new Error("Acceptance quiet observation is unavailable.");
      const phase = value => ["setup-required", "stopped", "starting", "running", "stopping", "error"].includes(value) ? value : "unknown";
      observed.runtimeBoundaryComparison = { sampledOnlyAtBounds: true,
        phaseBefore: phase(before?.phase), phaseAfter: phase(after?.phase),
        sessionCountBefore: Number.isSafeInteger(before?.sessionCount) ? before.sessionCount : null,
        sessionCountAfter: Number.isSafeInteger(after?.sessionCount) ? after.sessionCount : null,
        identityUnchanged: {
          endpoint: before?.endpoint === after?.endpoint,
          credentialGeneration: before?.credentialGeneration === after?.credentialGeneration,
          workspaceRoot: before?.workspaceRoot === after?.workspaceRoot,
          activeDesktopWorkspaceId: before?.activeDesktopWorkspace?.id === after?.activeDesktopWorkspace?.id,
        } };
      const tasks = snapshot => new Map(snapshot.projects.flatMap(project => project.tasks).map(task => [task.id, task]));
      const previous = tasks(beforeTasks), current = tasks(afterTasks);
      const matching = [...previous].filter(([id]) => current.has(id));
      const semantic = task => JSON.stringify([task.status, task.source, task.agent.presence,
        task.unreadUserMessageCount, task.coordinationPendingCount, task.currentStep, task.progressCurrent, task.progressTotal]);
      observed.taskBoundaryComparison = { sampledOnlyAtBounds: true, beforeCount: previous.size, afterCount: current.size,
        sameTaskIds: previous.size === current.size && matching.length === previous.size,
        semanticChanges: matching.filter(([id, task]) => semantic(task) !== semantic(current.get(id))).length,
        updatedAtChanges: matching.filter(([id, task]) => task.updatedAt !== current.get(id).updatedAt).length,
        lastActivityAtChanges: matching.filter(([id, task]) => task.lastActivityAt !== current.get(id).lastActivityAt).length,
        heartbeatAtChanges: matching.filter(([id, task]) => task.agent.lastHeartbeatAt !== current.get(id).agent.lastHeartbeatAt).length };
      if (heartbeatFixture) {
        const beforePair = heartbeatFixture.taskIds.map(id => previous.get(id)), afterPair = heartbeatFixture.taskIds.map(id => current.get(id));
        observed.controlledHeartbeatOrder = evaluateControlledHeartbeatOrder({
          observed, beforePair, afterPair, heartbeatFixture, heartbeatRecords,
          configuredRefreshIntervalMs: window.configuredRefreshIntervalMs,
        });
      }
      completedQuietWindows.push(observed);
      return observed;
    },
    async stop() {
      if (result !== null) return result;
      try { result = await call("stop"); }
      catch { result = null; }
      result ??= { available: false, nativePixelFlickerVerified: false, removed: false, reason: "observer-readback-unavailable" };
      result.controlledHeartbeatWindows = controlledHeartbeatWindows;
      if (result.available) result.quietWindows = [...completedQuietWindows, ...result.quietWindows.filter(window => window.interrupted)];
      return result;
    },
  };
}

function taskBusiness(task) {
  return JSON.stringify([task.title, task.status, task.source, task.category, task.summary, task.currentStep,
    task.progress, task.progressCurrent, task.progressTotal, task.unreadUserMessageCount,
    task.coordinationPendingCount, task.agent.id, task.agent.name]);
}

/** Same-project tasks retain their actual creation activity while only heartbeats change. */
export async function createHeartbeatOrderFixture({ mcp, workspaceDirectory }) {
  const agentId = "ui-acceptance-order-agent", agentName = "Acceptance order Agent", tasks = [];
  for (const label of ["A", "B"]) {
    const task = await mcp.tool("tasks.create", { projectRoot: workspaceDirectory, projectName: "Acceptance live project",
      title: "Acceptance stable order " + label, category: "testing", status: "running",
      summary: "Observe stable business state while only the Agent heartbeat changes.",
      currentStep: "Observe heartbeat ordering", progressCurrent: 0, progressTotal: 1,
      agentId, agentName, idempotencyKey: "ui-acceptance-order-" + label.toLowerCase() });
    if (typeof task?.id !== "string" || task.agent?.presence !== "online" || typeof task.lastActivityAt !== "string" || !Number.isFinite(Date.parse(task.lastActivityAt)))
      throw new Error("Controlled order fixture did not begin online with a valid creation activity timestamp.");
    tasks.push(task);
  }
  // Source contract: packages/control-plane/src/task-session-leases.ts.
  const onlineAfterMs = 45_000;
  return {
    taskIds: tasks.map(task => task.id), onlineAfterMs,
    businessActivityBaseline: tasks.map(task => ({ taskId: task.id, lastActivityAt: task.lastActivityAt })),
    async heartbeat(index) {
      if (![0, 1].includes(index)) throw new Error("Controlled heartbeat target is invalid.");
      const previous = tasks[index];
      const result = await mcp.tool("tasks.heartbeat", { taskId: previous.id, agentId, agentName, status: "running" });
      const next = result?.task;
      if (next?.id !== previous.id) throw new Error("Controlled heartbeat returned a different task.");
      const actualGapMs = Date.parse(next.agent.lastHeartbeatAt) - Date.parse(previous.agent.lastHeartbeatAt);
      tasks[index] = next;
      return { target: index === 0 ? "A" : "B", businessUnchanged: taskBusiness(previous) === taskBusiness(next),
        updatedAtChanged: previous.updatedAt !== next.updatedAt,
        heartbeatAtChanged: previous.agent.lastHeartbeatAt !== next.agent.lastHeartbeatAt,
        actualHeartbeatGapMs: Number.isFinite(actualGapMs) ? actualGapMs : null,
        withinOnlineWindow: Number.isFinite(actualGapMs) && actualGapMs >= 0 && actualGapMs <= onlineAfterMs,
        lastActivityAtUnchanged: next.lastActivityAt === previous.lastActivityAt && next.lastActivityLabel === previous.lastActivityLabel, online: next.agent.presence === "online" };
    },
    async finish() {
      const completed = [];
      for (const [index, task] of tasks.entries()) {
        try {
          const result = await mcp.tool("tasks.update", { taskId: task.id, agentId, agentName, status: "succeeded" });
          completed.push({ target: index === 0 ? "A" : "B", succeeded: result?.id === task.id && result.status === "succeeded" });
        } catch { completed.push({ target: index === 0 ? "A" : "B", succeeded: false }); }
      }
      return { complete: completed.every(task => task.succeeded), tasks: completed };
    },
  };
}
