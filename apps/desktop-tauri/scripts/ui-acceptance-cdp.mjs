import { assertActive, requireValue } from "./ui-acceptance-browser.mjs";

export function ownedPageTarget(targets, debuggerAddress, pageUrl) {
  requireValue(/^127\.0\.0\.1:[1-9][0-9]{0,4}$/u.test(debuggerAddress), "CDP requires an owned loopback debugger.");
  requireValue(Number(debuggerAddress.split(":")[1]) <= 65535, "CDP debugger port is invalid.");
  requireValue(Array.isArray(targets) && targets.length <= 32, "CDP target inventory is invalid.");
  const pages = targets.filter(target => target.type === "page" && target.url === pageUrl);
  requireValue(pages.length === 1, "CDP did not identify one exact owned WebDriver page.");
  const target = pages[0], url = new URL(target.webSocketDebuggerUrl);
  requireValue(url.protocol === "ws:" && url.host === debuggerAddress && !url.username && !url.password &&
    !url.search && !url.hash && /^\/devtools\/page\/[a-zA-Z0-9-]+$/u.test(url.pathname),
  "CDP target escaped the verified owned loopback endpoint.");
  requireValue(typeof target.id === "string" && url.pathname.endsWith(`/${target.id}`), "CDP target identity is inconsistent.");
  return { id: target.id, url: url.href };
}

/** Connect only after the runner has verified the browser process/profile/port. */
export async function connectOwnedPageCdp({driver,debuggerAddress,processId,processProof,signal}) {
  assertActive(signal);
  requireValue(processProof?.owned === true && processProof.profileMatches === true &&
    processProof.processes?.some(entry => entry.processId === processId), "CDP requires current owned-process proof.");
  requireValue(/^127\.0\.0\.1:[1-9][0-9]{0,4}$/u.test(debuggerAddress), "CDP endpoint must be loopback.");
  const pageUrl = await driver.command("/url");
  requireValue(/^(?:https?:\/\/tauri\.localhost|tauri:\/\/localhost)\//u.test(pageUrl), "Startup fault requires the owned built-in page.");
  const response = await fetch(`http://${debuggerAddress}/json/list`, { redirect: "error", signal: AbortSignal.timeout(5_000) });
  requireValue(response.ok, "CDP page inventory is unavailable.");
  const body = await response.text();
  requireValue(body.length <= 256 * 1024, "CDP page inventory exceeds its bound.");
  const target = ownedPageTarget(JSON.parse(body), debuggerAddress, pageUrl);
  requireValue(typeof WebSocket === "function", "The native acceptance runner requires Node's WebSocket client.");
  const socket = new WebSocket(target.url), pending = new Map(), listeners = new Map();
  let sequence = 0, closed = false;
  const rejectPending = () => {
    closed = true;
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error("The owned CDP page disconnected.")); }
    pending.clear();
  };
  socket.addEventListener("message", event => {
    if (typeof event.data !== "string" || event.data.length > 24 * 1024 * 1024) { socket.close(); return; }
    let message;
    try { message = JSON.parse(event.data); } catch { socket.close(); return; }
    if (message.id !== undefined) {
      const item = pending.get(message.id);
      if (!item) return;
      clearTimeout(item.timer); pending.delete(message.id);
      if (message.error) item.reject(new Error(`Owned CDP command failed: ${item.method}.`));
      else item.resolve(message.result ?? {});
    } else for (const listener of listeners.get(message.method) ?? []) listener(message.params ?? {});
  });
  socket.addEventListener("close", rejectPending);
  socket.addEventListener("error", rejectPending);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.close(); reject(new Error("Owned CDP connection timed out.")); }, 5_000);
    socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("Owned CDP connection failed.")); }, { once: true });
  });
  const onAbort = () => socket.close();
  signal?.addEventListener("abort", onAbort, { once: true });
  return {
    pageUrl, targetId: target.id,
    async command(method, params = {}) {
      assertActive(signal);
      requireValue(!closed && socket.readyState === WebSocket.OPEN && pending.size < 16, "Owned CDP page is unavailable.");
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Owned CDP command timed out: ${method}.`)); }, 10_000);
        pending.set(id, { resolve, reject, timer, method });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    on(method, callback) {
      const set = listeners.get(method) ?? new Set(); set.add(callback); listeners.set(method, set);
      return () => { set.delete(callback); };
    },
    close() { signal?.removeEventListener("abort", onAbort); listeners.clear(); socket.close(); rejectPending(); },
  };
}
