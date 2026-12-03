import assert from "node:assert/strict";
import test from "node:test";
import { browser, inspectLayout, readWebViewViewport, setWindowContentSize } from "./ui-acceptance-browser.mjs";

// Harness unit fixtures only: these tests do not launch or prove a native window.
const nativeClient = () => ({
  processId: 1234, windowId: 5678, dpi: 120, visible: true, minimized: false, maximized: false,
  clientUnit: "win32-physical-client-pixels-per-monitor-v2",
  physicalClientBounds: { x: 0, y: 0, width: 1300, height: 850 },
});
const viewport = () => ({
  innerWidth: 1040, innerHeight: 680, outerWidth: 1040, outerHeight: 680,
  devicePixelRatio: 1.25, visualViewport: { width: 1040, height: 680, scale: 1 },
});
const layout = () => ({
  width: 1040, height: 680, mode: "full", route: "overview",
  webview: viewport(), overflow: false, visibleNativeSelects: 0, visibleNativeDetails: 0,
});

function driverFixture({ native = nativeClient(), response = viewport() } = {}) {
  const calls = [];
  const driver = {
    windowMeasurements: [],
    async resizeNativeClient(width, height) {
      calls.push({ operation: "native-resize", width, height });
      return { ok: true, setupOnly: true };
    },
    async readNativeWindow() {
      calls.push({ operation: "native-read" });
      return structuredClone(native);
    },
    async command(path, method, body) {
      calls.push({ operation: "driver", path, method });
      assert.equal(path, "/execute/sync", "Geometry must not request an embedded browser window rectangle.");
      assert.equal(method, "POST");
      assert.equal(typeof body?.script, "string");
      return structuredClone(response);
    },
  };
  return { driver, calls };
}

test("native size setup uses exact physical client pixels and records an independently scaled DOM viewport", async () => {
  const css = { ...viewport(), innerWidth: 693, innerHeight: 453, devicePixelRatio: 1.875 };
  const { driver, calls } = driverFixture({ response: css });
  const evidence = await setWindowContentSize(driver, 1040, 680);
  assert.deepEqual(calls[0], { operation: "native-resize", width: 1040, height: 680 });
  assert.deepEqual(evidence.native.physicalClientBounds, nativeClient().physicalClientBounds);
  assert.deepEqual(evidence.requested, { width: 1040, height: 680, unit: "native-logical-client-pixels" });
  assert.deepEqual(evidence.viewport, { ...css, source: "dom-window" });
  assert.equal(evidence.dimensionAuthority, "owned-win32-per-monitor-v2");
  assert.equal(driver.windowMeasurements.length, 1);
  assert.deepEqual(driver.windowMeasurements[0], evidence);
  assert.equal("observed" in evidence, false);
});

test("an exact-looking DOM viewport cannot satisfy an incorrect native client size", { timeout: 15_000 }, async () => {
  const native = nativeClient();
  native.physicalClientBounds.width -= 1;
  const { driver } = driverFixture({ native });
  await assert.rejects(() => setWindowContentSize(driver, 1040, 680), error => {
    assert.match(error.message, /^Acceptance timed out: requested native client dimensions in physical pixels\./u);
    return true;
  });
  assert.equal(driver.windowMeasurements.length, 1);
  assert.equal(driver.windowMeasurements[0].native.physicalClientBounds.width, 1299);
  assert.equal(driver.windowMeasurements[0].viewport.innerWidth, 1040);
});

test("DOM viewport observation rejects empty dimensions and invalid pixel ratios", async () => {
  for (const invalid of [
    { innerWidth: 0 }, { innerHeight: 0 }, { innerWidth: Infinity },
    { devicePixelRatio: 0 }, { devicePixelRatio: NaN }, { devicePixelRatio: Infinity },
  ]) {
    const { driver } = driverFixture({ response: { ...viewport(), ...invalid } });
    await assert.rejects(() => readWebViewViewport(driver), /could not read the real WebView viewport/u);
  }
});

test("layout inspection retains native and DOM evidence without a browser window rectangle", async () => {
  const expected = layout(), { driver, calls } = driverFixture({ response: expected });
  const evidence = await inspectLayout(driver, browser(driver));
  assert.deepEqual(evidence.nativeWindow, nativeClient());
  assert.deepEqual(evidence.webview, expected.webview);
  assert.equal(evidence.dimensionAuthority, "owned-win32-per-monitor-v2");
  assert.equal("webdriverRect" in evidence, false);
  assert.equal(evidence.relativeTime.applicable, false);
  assert.equal(calls.filter(call => call.operation === "driver").length, 1);
});

test("layout inspection rejects invalid native geometry even when the DOM viewport is valid", async () => {
  for (const invalid of [
    { clientUnit: "css-reference-pixels-enclosing-webview" },
    { physicalClientBounds: { x: 0, y: 0, width: 0, height: 850 } },
    { physicalClientBounds: { x: 0, y: 0, width: 1300, height: 0 } },
    { physicalClientBounds: { x: 1, y: 0, width: 1300, height: 850 } },
    { dpi: 0 }, { visible: false }, { minimized: true },
  ]) {
    const { driver } = driverFixture({ native: { ...nativeClient(), ...invalid }, response: layout() });
    await assert.rejects(() => inspectLayout(driver, browser(driver)), /could not read the visible owned native client rectangle/u);
  }
});
