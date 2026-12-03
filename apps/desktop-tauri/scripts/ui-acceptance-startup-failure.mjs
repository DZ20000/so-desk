import { createHash } from "node:crypto";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { browser, requireValue, testId, waitFor } from "./ui-acceptance-browser.mjs";
import { connectOwnedPageCdp } from "./ui-acceptance-cdp.mjs";
import { containedPath, readFixture } from "./ui-acceptance-fixture.mjs";
import { verifyNativeClose } from "./ui-acceptance-window.mjs";
export { prepare } from "./ui-acceptance-fixture.mjs";

const DIST = resolve(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const hash = value => createHash("sha256").update(value).digest("hex");

async function builtAsset(name) {
  requireValue(/^[a-zA-Z0-9_.-]+\.js(?:\.map)?$/u.test(name), "Startup asset name is invalid.");
  const path = join(DIST, "assets", name), info = await lstat(path);
  requireValue(info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && info.size > 0 && info.size <= 20 * 1024 * 1024,
    "Startup artifact must be a bounded direct build file.");
  const bytes = await readFile(path);
  requireValue(bytes.length === info.size, "Startup build artifact changed during verification.");
  return bytes;
}

export function dynamicImports(source, sourceUrl) {
  const origin = new URL(sourceUrl), values = [];
  for (const match of source.matchAll(/\bimport\(\s*(["'])(\.\/?[a-zA-Z0-9_./-]+\.js)\1\s*\)/gu)) {
    const url = new URL(match[2], origin);
    requireValue(url.origin === origin.origin && /^\/assets\/[a-zA-Z0-9_.-]+\.js$/u.test(url.pathname) && !url.search && !url.hash,
      "The bootstrap lazy import is not one same-origin built asset.");
    values.push(url.href);
  }
  return [...new Set(values)];
}

async function reactLazyEntry(cdp, ui) {
  const scripts = await ui.read("return [...document.querySelectorAll('script[type=module][src]')].map(e=>e.src);");
  requireValue(scripts.length === 1, "Startup test requires one real Vite bootstrap module.");
  const resourceTree = await cdp.command("Page.getResourceTree");
  const frame = resourceTree.frameTree?.frame;
  requireValue(frame?.url === cdp.pageUrl, "CDP root frame no longer matches the owned page.");
  const bootstrapUrl = scripts[0], name = new URL(bootstrapUrl).pathname.split("/").at(-1);
  const response = await cdp.command("Page.getResourceContent", { frameId: frame.id, url: bootstrapUrl });
  requireValue(!response.base64Encoded && typeof response.content === "string", "The actual bootstrap source is unavailable.");
  const bootstrapBytes = await builtAsset(name);
  requireValue(hash(bootstrapBytes) === hash(response.content), "The native executable and current dist bootstrap differ; rebuild before testing.");
  const candidates = [];
  for (const url of dynamicImports(response.content, bootstrapUrl)) {
    const assetName = new URL(url).pathname.split("/").at(-1);
    const map = JSON.parse((await builtAsset(`${assetName}.map`)).toString("utf8"));
    if (Array.isArray(map.sources) && map.sources.some(source => /(?:^|\/)renderer\/app\/main\.tsx$/u.test(source.replaceAll("\\", "/")))) {
      const source = await cdp.command("Page.getResourceContent", { frameId: frame.id, url });
      const bytes = await builtAsset(assetName);
      requireValue(!source.base64Encoded && hash(source.content) === hash(bytes), "The native React chunk differs from the build artifact.");
      candidates.push({ url, assetName, sha256: hash(bytes), sourceMapProvesReactEntry: true });
    }
  }
  requireValue(candidates.length === 1, "The actual V2 React lazy entry could not be identified uniquely from build source maps.");
  return candidates[0];
}

export function uiReadyRequest(url, method, postData) {
  if (!/^https?:\/\/ipc\.localhost\/ui_ready$/u.test(url) || method !== "POST") return null;
  requireValue(typeof postData === "string" && postData.length <= 16 * 1024, "The real ui_ready request body is unavailable or too large.");
  const p = JSON.parse(postData).payload;
  requireValue(p && typeof p === "object", "The real ui_ready payload is missing.");
  // Deliberately omit URLs, error text and all request headers, including Tauri's
  // per-frame invoke key. Only the small readiness assertion enters the report.
  return { appChildCount: p.appChildCount, startupStage: p.startupStage,
    hasStartupError: typeof p.startupError === "string" && p.startupError.length > 0,
    windowLabel: p.windowLabel, rendererReleaseId: p.rendererReleaseId,
    rendererActivationId: p.rendererActivationId };
}

/** Independent invocation: --scenario scripts/ui-acceptance-startup-failure.mjs */
export async function run(context) {
  const { driver, directory, signal, processId, refreshProcessProof, environment } = context;
  await readFixture(directory);
  const ui = browser(driver, signal), checks = {};
  const check = (name, value) => { checks[name] = value === true; requireValue(checks[name], `Startup acceptance failed: ${name}.`); };
  const wait = (read, description, timeout) => waitFor(read, description, timeout, signal);
  await wait(() => ui.read("return document.querySelector('[data-testid=startup-state]')?.dataset.phase==='ready'&&!!$visible('[data-testid=app-root]');"), "initial real React readiness");
  const cdp = await connectOwnedPageCdp(context);
  let requestId = null, blocked = false, closed = false;
  const readiness = new Map();
  try {
    await cdp.command("Page.enable"); await cdp.command("Network.enable");
    const entry = await reactLazyEntry(cdp, ui);
    cdp.on("Network.requestWillBeSent", event => {
      if (event.request?.url === entry.url) requestId = event.requestId;
      if (/^https?:\/\/ipc\.localhost\/ui_ready$/u.test(event.request?.url ?? "") && event.request.method === "POST" && readiness.size < 4) {
        readiness.set(event.requestId, { url: event.request.url, method: event.request.method, body: event.request.postData,
          payload: null, outcome: "pending" });
      }
    });
    cdp.on("Network.loadingFailed", event => { if (event.requestId === requestId && event.blockedReason === "inspector") blocked = true; });
    cdp.on("Network.responseReceived", event => {
      const record = readiness.get(event.requestId);
      if (!record) return;
      const header = Object.entries(event.response?.headers ?? {}).find(([name]) => name.toLowerCase() === "tauri-response");
      record.outcome = header?.[1] === "error" ? "rejected" : header?.[1] === "ok" ? "resolved" : "unobservable";
    });
    await cdp.command("Network.setCacheDisabled", { cacheDisabled: true });
    // Exact URL only. Never block a bootstrap, IPC endpoint, dependency wildcard,
    // another WebView, or any production-service network connection.
    await cdp.command("Network.setBlockedURLs", { urls: [entry.url] });
    await cdp.command("Page.reload", { ignoreCache: true });
    const evidence = await wait(async () => {
      for (const [id,record] of readiness) if (!record.payload) {
        const body = record.body ?? (await cdp.command("Network.getRequestPostData", { requestId: id })).postData;
        record.payload = uiReadyRequest(record.url, record.method, body);
        delete record.body;
      }
      const calls = [...readiness.values()].map(record => ({ ...record.payload, outcome: record.outcome }));
      const value = await ui.read(`
        const fallback=$visible('[data-testid=startup-error]'),close=$visible('[data-testid=startup-close]');
        return {phase:document.querySelector('[data-testid=startup-state]')?.dataset.phase,
          fallbackVisible:!!fallback,closeVisible:!!close,closeDisabled:close?.disabled===true,
          fallbackOutsideReact:!!fallback&&!fallback.closest('#app,[data-testid=app-root]'),
          renderedApp:!!$visible('[data-testid=app-root]')};`);
      return blocked && value.phase === "error" && value.fallbackVisible && value.closeVisible &&
        calls.some(call => call.hasStartupError && call.appChildCount === 0 && call.outcome === "rejected") ? { ...value, calls } : null;
    }, "blocked React chunk, failed real ui_ready and independent fallback");
    check("actual-react-chunk-blocked", blocked);
    check("failed-readiness-observed", evidence.calls.length === 1 && evidence.calls[0].windowLabel === "main" && evidence.calls[0].startupStage !== "ready");
    check("framework-independent-error-and-close", evidence.fallbackOutsideReact && !evidence.renderedApp && !evidence.closeDisabled);
    const png = Buffer.from(await driver.command("/screenshot"), "base64");
    requireValue(png.length <= 24 * 1024 * 1024 && png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])), "Startup failure screenshot is invalid.");
    await writeFile(containedPath(directory, join(directory,"startup-lazy-chunk-failure.png")), png, { flag: "wx" });
    // This independent run created no approval. Stop only its runtime, then prove
    // the framework-independent Close control exits the same owned processes.
    await ui.control("runtime.stop");
    const close = await verifyNativeClose({ui,check,processId,refreshProcessProof,environment}, testId("startup-close"));
    closed = true;
    return { passed: true, complete: true, mode: "owned-native-cdp-exact-lazy-chunk-block", checks,
      entry: { assetName: entry.assetName, sha256: entry.sha256, sourceMapProvesReactEntry: true },
      evidence, close, artifacts: ["startup-lazy-chunk-failure.png"], uiReadyObservation: "real-ipc-request-and-tauri-response-header",
      syntheticUiReady: false, patchedTauriBridge: false, productionFaultSwitch: false };
  } finally {
    if (!closed) {
      await cdp.command("Network.setBlockedURLs", { urls: [] }).catch(() => undefined);
      await cdp.command("Network.setCacheDisabled", { cacheDisabled: false }).catch(() => undefined);
      // Discard the failed document after removing the per-target network fault.
      await cdp.command("Page.reload", { ignoreCache: true }).catch(() => undefined);
    }
    cdp.close();
  }
}
