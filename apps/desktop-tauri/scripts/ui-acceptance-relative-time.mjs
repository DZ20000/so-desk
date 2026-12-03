// Read-only native evidence; no formatter, clock, UI action, or business mutation.
function collectTaskBrowserTimes() {
  const painted = (element) => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    let left = Math.max(0, rect.left), top = Math.max(0, rect.top);
    let right = Math.min(innerWidth, rect.right), bottom = Math.min(innerHeight, rect.bottom);
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || Number(style.opacity) === 0) return false;
      if (node !== element) {
        const bounds = node.getBoundingClientRect();
        if (/auto|scroll|hidden|clip/.test(style.overflowX)) { left = Math.max(left, bounds.left); right = Math.min(right, bounds.right); }
        if (/auto|scroll|hidden|clip/.test(style.overflowY)) { top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom); }
      }
    }
    return rect.width > 0 && rect.height > 0 && right > left && bottom > top;
  };
  const page = [...document.querySelectorAll('[data-testid="task-browser"][data-mode="full"]')].find(painted);
  if (!page) return { pageVisible: false };
  const rows = [...page.querySelectorAll('[data-testid="task-entry"][data-task-id]')].filter(painted)
    .map(opener => ({ opener, card: opener.closest(".tasks-row-card") }))
    .filter(({ card }) => card !== null && page.contains(card) && painted(card));
  const rendererNowMs = Date.now();
  return {
    pageVisible: true, rendererNowMs, language: document.documentElement.lang, visibleTaskRowCount: rows.length,
    times: rows.flatMap(({ opener, card }) => [...card.querySelectorAll("time[datetime]")].filter(painted).map(time => ({
      taskId: opener.dataset.taskId, kind: time.dataset.timeKind ?? null,
      datetime: time.getAttribute("datetime"), text: time.innerText.trim(),
    }))),
  };
}

function hasFutureMeaning(text, language) {
  if (language === "en") return /\bin\s+\d|\btomorrow\b|\bnext\s+(?:second|minute|hour|day|week|month|year)\b/iu.test(text);
  if (language === "zh-CN") return /\d[\d.,\s]*(?:秒|分钟|小时|天|周|个月|年)后|明天|后天|下(?:个)?(?:星期|周|月|年)/u.test(text);
  return null;
}

/** Only Full Task Browser rows are in scope; other pages perform no extra driver or IPC reads. */
export async function inspectRelativeTime(ui, { mode, route }) {
  const base = { scope: "full-task-browser-visible-rows", applicable: false, measurementValid: false,
    pastDisplayedAsFuture: null, measurements: [], nativePixelFlickerVerified: false };
  if (mode !== "full" || route !== "tasks") return { ...base, reason: "outside-full-task-browser" };
  const dom = await ui.read(`return (${collectTaskBrowserTimes.toString()})();`);
  if (!dom.pageVisible) return { ...base, reason: "task-browser-not-visible" };
  if (dom.times.length === 0) return { ...base, reason: "no-rendered-task-time-markers",
    rendererNowMs: dom.rendererNowMs, language: dom.language, visibleTaskRowCount: dom.visibleTaskRowCount };
  // A separate real IPC read may observe a newer heartbeat than the rendered row.
  // Preserve both values; equality is evidence, not an atomic-snapshot assertion.
  const snapshot = await ui.control("tasks.snapshot", { offset: 0, limit: 64 });
  const tasks = new Map((snapshot?.projects ?? []).flatMap(project => project.tasks ?? []).map(task => [task.id, task]));
  const measurements = dom.times.map(time => {
    const task = tasks.get(time.taskId), datetimeMs = Date.parse(time.datetime);
    const lastHeartbeatAt = task?.agent?.lastHeartbeatAt ?? null, lastActivityAt = task?.lastActivityAt ?? null;
    const updatedAt = task?.updatedAt ?? null;
    // "Updated" means business activity, independent of an Agent's lease.
    // Legacy records without a valid activity timestamp fall back to updatedAt.
    const businessField = lastActivityAt !== null && Number.isFinite(Date.parse(lastActivityAt)) ? "lastActivityAt"
      : updatedAt !== null && Number.isFinite(Date.parse(updatedAt)) ? "updatedAt" : null;
    const selectedField = time.kind === "updated" ? businessField
      : time.kind === "heartbeat" ? "agent.lastHeartbeatAt"
      : time.kind === "activity" ? "lastActivityAt" : null;
    const sourceDatetime = selectedField === "agent.lastHeartbeatAt" ? lastHeartbeatAt
      : selectedField === "lastActivityAt" ? lastActivityAt : selectedField === "updatedAt" ? updatedAt : null;
    const sourceDatetimeMs = sourceDatetime === null ? NaN : Date.parse(sourceDatetime);
    const futureMeaning = hasFutureMeaning(time.text, dom.language);
    const valid = Number.isFinite(dom.rendererNowMs) && Number.isFinite(datetimeMs)
      && Number.isFinite(sourceDatetimeMs) && futureMeaning !== null && time.text.length > 0
      && (time.kind !== "updated" || datetimeMs === sourceDatetimeMs);
    const actualAgeMs = Number.isFinite(datetimeMs) ? dom.rendererNowMs - datetimeMs : null;
    return { ...time, datetimeMs: Number.isFinite(datetimeMs) ? datetimeMs : null, actualAgeMs, futureMeaning,
      measurementValid: valid, pastDisplayedAsFuture: actualAgeMs !== null && actualAgeMs > 5000 && futureMeaning === true,
      source: { taskFound: !!task, selectedField, lastHeartbeatAt, lastActivityAt, updatedAt, datetime: sourceDatetime,
        matchesRenderedDatetime: Number.isFinite(datetimeMs) && Number.isFinite(sourceDatetimeMs) ? datetimeMs === sourceDatetimeMs : null } };
  });
  return { ...base, applicable: true, reason: "measured", rendererNowMs: dom.rendererNowMs,
    language: dom.language, visibleTaskRowCount: dom.visibleTaskRowCount, measuredTimeCount: measurements.length,
    measurementValid: measurements.every(time => time.measurementValid),
    pastDisplayedAsFuture: measurements.filter(time => time.pastDisplayedAsFuture).length,
    snapshot: { read: true, limit: 64, readAfterDom: true, atomicWithDom: false,
      matchedRenderedTimes: measurements.filter(time => time.source.matchesRenderedDatetime === true).length },
    measurements };
}
