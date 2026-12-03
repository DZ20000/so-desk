import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { inspectRelativeTime } from "./ui-acceptance-relative-time.mjs";

const activity = "2026-11-24T10:00:00.000Z", heartbeat = "2026-11-24T10:09:59.000Z";
async function observe({ task = {}, time = {}, language = "en" } = {}) {
  const ui = {
    read: async () => ({ pageVisible: true, rendererNowMs: Date.parse("2026-11-24T10:10:00.000Z"), language,
      visibleTaskRowCount: 1, times: [{ taskId: "fixture", kind: "updated", datetime: activity, text: "10 min. ago", ...time }] }),
    control: async (method, parameters) => {
      assert.equal(method, "tasks.snapshot"); assert.deepEqual(parameters, { offset: 0, limit: 64 });
      return { projects: [{ tasks: [{ id: "fixture", lastActivityAt: activity, updatedAt: heartbeat,
        agent: { lastHeartbeatAt: heartbeat }, ...task }] }] };
    },
  };
  return inspectRelativeTime(ui, { mode: "full", route: "tasks" });
}
test("business timestamp remains authoritative when a legacy heartbeat advances updatedAt", async () => {
  const result = await observe();
  assert.equal(result.measurementValid, true);
  assert.equal(result.measurements[0].source.selectedField, "lastActivityAt");
  assert.equal(result.snapshot.matchedRenderedTimes, 1);
  assert.equal(result.pastDisplayedAsFuture, 0);
});
test("legacy missing or invalid business timestamp falls back to updatedAt", async () => {
  for (const lastActivityAt of [null, "invalid"]) {
    const result = await observe({ task: { lastActivityAt, updatedAt: activity } });
    assert.equal(result.measurementValid, true);
    assert.equal(result.measurements[0].source.selectedField, "updatedAt");
  }
});
test("an updated row showing the heartbeat cannot satisfy a business timestamp", async () => {
  const result = await observe({ time: { datetime: heartbeat, text: "1 sec. ago" } });
  assert.equal(result.measurementValid, false);
  assert.equal(result.measurements[0].source.matchesRenderedDatetime, false);
});
test("unknown time kind or unavailable source cannot satisfy measured-time evidence", async () => {
  assert.equal((await observe({ time: { kind: "unrecognized" } })).measurementValid, false);
  assert.equal((await observe({ task: { lastActivityAt: null, updatedAt: null } })).measurementValid, false);
});
test("past timestamps rendered with future meaning fail in English and Chinese", async () => {
  for (const [language, text] of [["en", "in 10 minutes"], ["zh-CN", "10分钟后"]]) {
    const result = await observe({ language, time: { text } });
    assert.equal(result.measurementValid, true);
    assert.equal(result.pastDisplayedAsFuture, 1);
  }
});


// These DOM fixtures execute the collector; they do not establish native rendering.
function browserDom(rows) {
  const dom = new JSDOM('<!doctype html><html lang="en"><head><style>* { opacity: 1; visibility: visible; }</style></head><body>'
    + '<main data-testid="task-browser" data-mode="full">' + rows + '</main></body></html>', { runScripts: "outside-only" });
  const { window } = dom;
  Object.defineProperty(window.HTMLElement.prototype, "innerText", { get() { return this.textContent ?? ""; } });
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    const [left, top, width, height] = (this.dataset.rect ?? "0,0,800,600").split(",").map(Number);
    return { left, top, width, height, right: left + width, bottom: top + height };
  };
  return dom;
}
function rowMarkup(taskId, footer = "", datetime = activity) {
  return '<div class="tasks-row-card tasks-recent-row" data-variant="list">'
    + '<button data-testid="task-entry" data-task-id="' + taskId + '" data-variant="list">Task</button>'
    + '<span class="tasks-row-footer" ' + footer + '><time datetime="' + datetime
    + '" data-time-kind="updated">Updated 10 min. ago</time></span></div>';
}
test("the real collector finds a visible business time in the row opener's sibling footer", async () => {
  const dom = browserDom(rowMarkup("fixture"));
  let snapshotReads = 0;
  try {
    const result = await inspectRelativeTime({
      read: async script => dom.window.Function(script)(),
      control: async (method, parameters) => {
        snapshotReads += 1;
        assert.equal(method, "tasks.snapshot"); assert.deepEqual(parameters, { offset: 0, limit: 64 });
        return { projects: [{ tasks: [{ id: "fixture", lastActivityAt: activity, updatedAt: heartbeat,
          agent: { lastHeartbeatAt: heartbeat } }] }] };
      },
    }, { mode: "full", route: "tasks" });
    assert.equal(snapshotReads, 1);
    assert.equal(result.visibleTaskRowCount, 1);
    assert.equal(result.measuredTimeCount, 1);
    assert.equal(result.measurementValid, true);
    assert.equal(result.measurements[0].taskId, "fixture");
    assert.equal(result.measurements[0].kind, "updated");
    assert.equal(result.measurements[0].source.selectedField, "lastActivityAt");
    assert.equal(result.measurements[0].source.matchesRenderedDatetime, true);
  } finally { dom.window.close(); }
});
test("the real collector rejects sibling times hidden or clipped by their ancestors", async () => {
  const dom = browserDom(rowMarkup("hidden", 'style="display:none"')
    + rowMarkup("clipped", 'style="overflow:hidden" data-rect="0,0,40,20"')
    + rowMarkup("transparent", 'style="opacity:0"'));
  dom.window.document.querySelector('[data-task-id="clipped"]').nextElementSibling.querySelector("time").dataset.rect = "0,50,40,20";
  try {
    const result = await inspectRelativeTime({
      read: async script => dom.window.Function(script)(),
      control: async () => { assert.fail("No unpainted time may trigger or satisfy the independent snapshot measurement."); },
    }, { mode: "full", route: "tasks" });
    assert.equal(result.visibleTaskRowCount, 3);
    assert.equal(result.applicable, false);
    assert.equal(result.measurementValid, false);
    assert.equal(result.reason, "no-rendered-task-time-markers");
    assert.deepEqual(result.measurements, []);
  } finally { dom.window.close(); }
});
