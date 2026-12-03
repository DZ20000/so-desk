import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { createHeartbeatOrderFixture, evaluateControlledHeartbeatOrder, startFrameObservation } from "./ui-acceptance-frame-observation.mjs";

// Executes the real injected observer against isolated DOM fixtures. This is not native acceptance.
async function pageFixture(context, { owner = "Acceptance Agent", state = "Running", language = "en" } = {}) {
  const dom = new JSDOM('<!doctype html><html><head><style>* { opacity: 1; visibility: visible; }</style></head><body>' +
    '<div data-testid="app-root" data-ui-mode="full"><main data-testid="route-content" data-route="overview">' +
    '<h1>Tasks</h1><section data-testid="overview-live-tasks"></section></main></div></body></html>',
  { url: "https://acceptance.invalid", runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom, { document } = window;
  document.documentElement.lang = language;
  document.documentElement.dataset.theme = "light";
  window.localStorage.setItem("sovereign.ui.settings.v1", JSON.stringify({ refreshIntervalMs: 1000 }));
  let now = 0, frameId = 0, key, visibility = "visible";
  const frames = new Map();
  Object.defineProperty(window.performance, "now", { value: () => now });
  Object.defineProperty(document, "visibilityState", { get: () => visibility });
  window.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
  window.cancelAnimationFrame = id => frames.delete(id);
  window.Element.prototype.getBoundingClientRect = function () {
    return { x: 10, y: 10, left: 10, top: 10, width: 400, height: 40, right: 410, bottom: 50 };
  };
  const list = document.querySelector("[data-testid=overview-live-tasks]");
  for (const id of ["A", "B"]) {
    const card = document.createElement("div");
    card.className = "tasks-row-card tasks-activity-card";
    card.innerHTML = '<button data-testid="task-entry" data-recorded-status="running" data-state="running">' +
      '<span class="tasks-row-title">Fixture task</span></button><span class="tasks-row-footer">' +
      '<span class="tasks-row-context"><span class="tasks-row-owner"></span> · <span></span></span></span>';
    card.querySelector("button").dataset.taskId = id;
    card.querySelector(".tasks-row-owner").textContent = owner;
    card.querySelector(".tasks-row-context > span:last-child").textContent = state;
    list.append(card);
  }
  const observer = await startFrameObservation({ async command(path, method, body) {
    assert.equal(path, "/execute/sync"); assert.equal(method, "POST");
    key ??= body.args[0];
    return window.Function(body.script).apply(window, body.args);
  } });
  context.after(async () => { await observer.stop(); window.close(); });
  window[key].beginQuiet("overview", ["A", "B"]);
  return {
    window, document, list,
    state: id => list.querySelector('[data-task-id="' + id + '"]').closest(".tasks-activity-card")
      .querySelector(".tasks-row-context > span:last-child"),
    frame(at) {
      now = at;
      const callbacks = [...frames.values()]; frames.clear();
      assert.equal(callbacks.length, 1);
      for (const callback of callbacks) callback(at);
    },
    setVisibility(value) { visibility = value; },
    finish() {
      const observed = JSON.parse(JSON.stringify(window[key].finishQuiet()));
      observed.taskBoundaryComparison = { sameTaskIds: true, semanticChanges: 0 };
      return observed;
    },
  };
}

function assess(observed, mutate = () => {}) {
  const at = "2026-01-01T00:00:00.000Z";
  const pair = ["A", "B"].map(id => ({ id, status: "running", agent: { presence: "online" }, lastActivityAt: at }));
  const input = { observed, beforePair: structuredClone(pair), afterPair: structuredClone(pair),
    configuredRefreshIntervalMs: 1000,
    heartbeatFixture: { onlineAfterMs: 45_000, businessActivityBaseline: pair.map(task => ({ taskId: task.id, lastActivityAt: at })) },
    heartbeatRecords: Array.from({ length: 4 }, () => ({ businessUnchanged: true, heartbeatAtChanged: true,
      updatedAtChanged: false, lastActivityAtUnchanged: true, online: true, withinOnlineWindow: true })) };
  mutate(input);
  return evaluateControlledHeartbeatOrder(input);
}
function sampleWindow(page) { for (const at of [0, 1000, 2000, 3000, 4000]) page.frame(at); return page.finish(); }
function rejectsRendered(result) {
  assert.equal(result.passed, false);
  assert.ok(result.reasons.includes("controlled-pair-not-continuously-rendered-running"));
}

for (const [language, state] of [["en", "Running"], ["zh-CN", "运行中"]]) {
  test("visible " + language + " work state is independent from the owner and API Agent presence", async context => {
    const page = await pageFixture(context, { owner: "Online", state, language });
    const observed = sampleWindow(page), result = assess(observed);
    assert.equal(observed.controlledPair.renderedRunningSamples, 5);
    assert.equal(observed.controlledPair.missingSamples, 0);
    assert.equal("liveSamples" in observed.controlledPair, false);
    assert.equal(result.passed, true);
    assert.equal(result.continuouslyObservedAgentPresence, false);
    assert.equal(result.agentPresenceSource, "task-api-boundaries-and-each-controlled-heartbeat");
    assert.deepEqual(observed.channels["list.overview.states"].final.map(row => row.renderedWorkState), ["running", "running"]);
    assert.equal(JSON.stringify(observed).includes("Online"), false, "Observer must not retain the Agent name.");
  });
}

for (const owner of ["Online", "Running", "Online · Running"]) {
  test("owner text " + JSON.stringify(owner) + " cannot make a Blocked card satisfy rendered Running", async context => {
    const page = await pageFixture(context, { owner, state: "Blocked" });
    const observed = sampleWindow(page);
    assert.equal(observed.controlledPair.renderedRunningSamples, 0);
    assert.equal(observed.controlledPair.missingSamples, 0);
    rejectsRendered(assess(observed));
  });
}

for (const [name, change] of [
  ["missing state", page => page.state("A").remove()],
  ["transparent state", page => { page.state("A").style.opacity = "0"; }],
  ["hidden state", page => { page.state("A").style.visibility = "hidden"; }],
  ["hidden footer", page => { page.state("A").parentElement.style.display = "none"; }],
]) {
  test(name + " cannot be replaced by Running data attributes or owner text", async context => {
    const page = await pageFixture(context, { owner: "Running" });
    change(page);
    const observed = sampleWindow(page);
    assert.equal(observed.controlledPair.missingSamples, 0);
    assert.equal(observed.controlledPair.renderedRunningSamples, 0);
    rejectsRendered(assess(observed));
  });
}

test("a missing controlled row remains an acceptance failure", async context => {
  const page = await pageFixture(context);
  page.list.querySelector('[data-task-id="B"]').closest(".tasks-activity-card").remove();
  const observed = sampleWindow(page);
  assert.equal(observed.controlledPair.missingSamples, 5);
  rejectsRendered(assess(observed));
});

test("a temporary visible state change fails even after Running is restored", async context => {
  const page = await pageFixture(context);
  page.frame(0); page.frame(1000);
  page.state("A").textContent = "Blocked"; page.frame(2000);
  page.state("A").textContent = "Running"; page.frame(3000); page.frame(4000);
  const observed = page.finish();
  assert.equal(observed.controlledPair.renderedRunningSamples, 4);
  assert.equal(observed.channels["list.overview.states"].changes, 2);
  rejectsRendered(assess(observed));
});

test("a temporary pair reorder still fails when every card remains Running", async context => {
  const page = await pageFixture(context);
  page.frame(0); page.frame(1000);
  page.list.prepend(page.list.lastElementChild); page.frame(2000);
  page.list.prepend(page.list.lastElementChild); page.frame(3000); page.frame(4000);
  const observed = page.finish(), result = assess(observed);
  assert.equal(observed.controlledPair.renderedRunningSamples, 5);
  assert.equal(result.passed, false);
  assert.ok(result.reasons.includes("heartbeat-only-relative-order-changed"));
});

test("hidden observation periods cannot satisfy the stationary coverage gate", async context => {
  const page = await pageFixture(context);
  page.frame(0); page.setVisibility("hidden"); page.frame(1000);
  page.setVisibility("visible"); page.frame(2000); page.frame(3000); page.frame(4000);
  const result = assess(page.finish());
  assert.equal(result.passed, false);
  assert.ok(result.reasons.includes("stationary-visible-period-coverage"));
});

test("visible Running never substitutes for API online and unchanged business boundaries", async context => {
  const observed = sampleWindow(await pageFixture(context));
  const offline = assess(observed, input => { input.afterPair[0].agent.presence = "stale"; });
  assert.equal(offline.passed, false);
  assert.deepEqual(offline.reasons, ["controlled-pair-api-not-online-at-bounds"]);
  const changed = assess(observed, input => { input.afterPair[0].status = "blocked"; });
  assert.equal(changed.passed, false);
  assert.ok(changed.reasons.includes("controlled-pair-api-business-boundary"));
  const missing = assess(observed, input => { input.afterPair[0] = undefined; });
  assert.equal(missing.passed, false);
  assert.ok(missing.reasons.includes("controlled-pair-api-not-online-at-bounds"));
});

test("all four heartbeat API records must preserve the online window and business invariants", async context => {
  const observed = sampleWindow(await pageFixture(context));
  for (const [field, value] of [["failed", true], ["businessUnchanged", false], ["heartbeatAtChanged", false],
    ["updatedAtChanged", true], ["lastActivityAtUnchanged", false], ["online", false], ["withinOnlineWindow", false]]) {
    const result = assess(observed, input => { input.heartbeatRecords[2][field] = value; });
    assert.equal(result.passed, false, field);
    assert.ok(result.reasons.includes("heartbeat-api-fixture-contract"), field);
  }
  assert.ok(assess(observed, input => { input.heartbeatRecords.pop(); }).reasons.includes("heartbeat-api-fixture-contract"));
});

test("business changes, connection returns, and loading regressions retain their separate gates", async context => {
  const observed = sampleWindow(await pageFixture(context));
  for (const [reason, mutate] of [
    ["business-data-changed", input => { input.observed.taskBoundaryComparison.semanticChanges = 1; }],
    ["business-data-changed", input => { input.observed.taskBoundaryComparison.sameTaskIds = false; }],
    ["connection-status-returned-without-input", input => { input.observed.channels["connection.band"].returnsToPrevious = 1; }],
    ["loaded-list-returned-to-loading", input => { input.observed.channels["list.overview.presentation"].contentToLoading = 1; }],
  ]) {
    const result = assess(structuredClone(observed), mutate);
    assert.equal(result.passed, false);
    assert.ok(result.reasons.includes(reason));
  }
});

test("the heartbeat fixture retains the exact 45 second online-window limit", async () => {
  const tasks = new Map(), base = Date.parse("2026-01-01T00:00:00.000Z");
  let gap = 45_000;
  const fixture = await createHeartbeatOrderFixture({ workspaceDirectory: "isolated-fixture",
    mcp: { async tool(name, input) {
      if (name === "tasks.create") {
        const task = { ...input, id: String(tasks.size), source: "agent", createdAt: new Date(base).toISOString(),
          updatedAt: new Date(base).toISOString(), lastActivityAt: new Date(base).toISOString(), lastActivityLabel: "created",
          agent: { id: input.agentId, name: input.agentName, presence: "online", lastHeartbeatAt: new Date(base).toISOString() } };
        tasks.set(task.id, task); return structuredClone(task);
      }
      assert.equal(name, "tasks.heartbeat");
      const task = tasks.get(input.taskId);
      task.agent.lastHeartbeatAt = new Date(Date.parse(task.agent.lastHeartbeatAt) + gap).toISOString();
      return { task: structuredClone(task) };
    } } });
  assert.equal(fixture.onlineAfterMs, 45_000);
  const boundary = await fixture.heartbeat(0);
  assert.equal(boundary.actualHeartbeatGapMs, 45_000);
  assert.equal(boundary.withinOnlineWindow, true);
  assert.equal(boundary.businessUnchanged, true);
  gap = 45_001;
  const late = await fixture.heartbeat(0);
  assert.equal(late.actualHeartbeatGapMs, 45_001);
  assert.equal(late.withinOnlineWindow, false);
});
