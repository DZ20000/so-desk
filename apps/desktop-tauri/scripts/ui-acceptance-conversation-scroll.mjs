import { requireValue, testId } from "./ui-acceptance-browser.mjs";

const stream = '[data-testid="scroll-region"][data-region="conversation"]';
const probeKey = "__scrAcceptanceConversationScroll";

/** Observe frames only; native actions and MCP writes drive the real UI. */
function observeScroll(marker, taskId, key) {
  if (window[key]) throw new Error("A previous scroll observation is still active.");
  const probe = { samples: [], started: performance.now(), frame: null, done: false, observed: false, settled: false, truncated: false, framesAfterMarker: 0 };
  window[key] = probe;
  let stable = 0;
  const sample = () => {
    const list = document.querySelector('[data-testid="message-list"][data-task-id="' + CSS.escape(taskId) + '"]');
    const region = list?.closest('[data-region="conversation"]');
    if (region && region.clientHeight > 0) {
      const markerSeen = list.textContent.includes(marker);
      const value = { top: region.scrollTop, max: region.scrollHeight - region.clientHeight, height: region.clientHeight, markerSeen };
      const previous = probe.samples.at(-1);
      const unchanged = previous && Math.abs(previous.top - value.top) < 1 && previous.max === value.max && previous.height === value.height;
      stable = unchanged && probe.observed ? stable + 1 : 0;
      probe.observed ||= markerSeen;
      if (markerSeen) probe.framesAfterMarker += 1;
      // Keep the first visible frame and every movement, including cached
      // content before the new reply arrives. Omit only pre-update stillness.
      if (!unchanged || probe.observed) probe.samples.push(value);
      if (probe.samples.length >= 180) { probe.truncated = true; probe.done = true; }
      if (probe.framesAfterMarker >= 18 && stable >= 8) { probe.settled = true; probe.done = true; }
    }
    if (performance.now() - probe.started > 25000) probe.done = true;
    if (!probe.done) probe.frame = requestAnimationFrame(sample);
  };
  probe.frame = requestAnimationFrame(sample);
  return true;
}

export async function verifyAutomaticConversationScroll({ ui, mcp, live, agentId, fixture, wait, check, capture }) {
  const send = async (content) => {
    const result = await mcp.tool("tasks.message.send", {
      taskId: live.id, agentId, agentName: "Acceptance live Agent", content,
    });
    const saved = result.messages.findLast(message => message.content === content && message.agentId === agentId);
    requireValue(saved?.role === "assistant", "Scroll fixture message was not stored by the expected Agent.");
    return saved;
  };
  const read = () => ui.read("const e=$visible(arguments[0]);return e?{top:e.scrollTop,max:e.scrollHeight-e.clientHeight,height:e.clientHeight}:null;", stream);
  const bottom = () => wait(async () => {
    const value = await read();
    return value && value.max > value.height && value.max - value.top <= 2 ? value : null;
  }, "scroll fixture follows the newest message");
  const longReply = label => Array.from({ length: 32 }, (_, index) =>
    label + " paragraph " + (index + 1) + ". Isolated acceptance text for a returning conversation.").join("\n\n");
  const sampleUpdate = async (marker, startTop, action) => {
    await ui.read("return (" + observeScroll.toString() + ")(arguments[0],arguments[1],arguments[2]);", marker, live.id, probeKey);
    try {
      await action();
      const result = await wait(() => ui.read("const p=window[arguments[0]];return p?.done?{samples:p.samples,observed:p.observed,settled:p.settled,truncated:p.truncated,framesAfterMarker:p.framesAfterMarker}:null;", probeKey),
        "native scroll frame observation");
      requireValue(result.observed && result.settled && !result.truncated && result.framesAfterMarker >= 18,
        "The real updated conversation did not produce a complete frame observation.");
      const last = result.samples.at(-1);
      const origin = startTop ?? result.samples[0].top;
      // Ignore tiny layout corrections. A long replay crosses well away from
      // both the prior position and the current bottom for multiple frames.
      const intermediate = result.samples.filter(value => value.top > origin + 80 && value.max - value.top > 80);
      return { ...result, startTop: origin, intermediateFrames: intermediate.length, atBottom: last.max - last.top <= 2 };
    } finally {
      await ui.read("const p=window[arguments[0]];if(p)cancelAnimationFrame(p.frame);delete window[arguments[0]];return true;", probeKey);
    }
  };

  const seed = await send(longReply("Scroll baseline " + fixture.runId));
  await wait(() => ui.read("return !!$visible('[data-message-id=\"'+arguments[0]+'\"]');", seed.id), "scroll baseline rendered");
  const initial = await bottom();
  const marker = "Direct follow " + fixture.runId;
  const follow = await sampleUpdate(marker, initial.top, () => send(longReply(marker)));
  check("conversation-auto-follow-without-long-animation", follow.atBottom && follow.intermediateFrames === 0);

  await ui.wheel(stream, -700);
  const beforeManualReturn = await wait(async () => {
    const value = await read();
    return value && value.max - value.top > 300 ? value : null;
  }, "native wheel leaves the bottom without a new message");
  const manualReturnVisible = await wait(() => ui.read("return !!$visible('.tasks-jump');"),
    "return-to-bottom control without a new message");
  check("conversation-manual-return-without-new-message-visible", manualReturnVisible);
  await ui.pointer(".tasks-jump");
  const manualReturn = { before: beforeManualReturn, after: await bottom() };
  check("conversation-manual-return-without-new-message-reaches-bottom", manualReturn.after.max - manualReturn.after.top <= 2);

  await ui.wheel(stream, -700);
  const reading = await wait(async () => {
    const value = await read();
    return value && value.max - value.top > 300 ? value : null;
  }, "native wheel moves into earlier messages");
  const readingMarker = "Reading-position fixture " + fixture.runId;
  const retained = await sampleUpdate(readingMarker, reading.top, () => send(readingMarker));
  const retainedLast = retained.samples.at(-1);
  check("conversation-new-reply-preserves-reading-position", retained.samples.every(value => Math.abs(value.top - reading.top) <= 2) &&
    retainedLast.max - retainedLast.top > 300);
  await ui.pointer(".tasks-jump");
  const beforeReturn = await bottom();

  await ui.navigate("overview");
  const returnMarker = "Return from background " + fixture.runId;
  const returned = await sampleUpdate(returnMarker, null, async () => {
    await send(longReply(returnMarker));
    await ui.pointer(testId("overview-live-tasks") + " " + testId("task-entry") + '[data-task-id="' + live.id + '"]');
  });
  await capture("conversation-scroll-return.png", { scrolling: { automatic: follow, manualReturn, reading: retained, returned, beforeReturn } });
  check("conversation-return-without-long-animation", returned.atBottom && returned.intermediateFrames === 0);
  return { automatic: follow, manualReturn, reading: { before: reading, after: retained }, returned, beforeReturn, nativeWheelAndPointer: true };
}
