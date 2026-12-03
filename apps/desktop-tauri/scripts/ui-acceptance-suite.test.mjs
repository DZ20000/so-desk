import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { parseSuiteArguments } from "./run-ui-acceptance-suite.mjs";

const script = fileURLToPath(new URL("./run-ui-acceptance-suite.mjs", import.meta.url));

function invokeSuite(argv) {
  const environment = { ...process.env };
  delete environment.SCR_UI_TEST_EXECUTABLE;
  delete environment.SCR_UI_TEST_DRIVER;
  return spawnSync(process.execPath, [script, ...argv], {
    env: environment, encoding: "utf8", timeout: 15_000, windowsHide: true,
  });
}

test("suite accepts only explicit executable/driver inputs and CLI overrides named environment values", () => {
  const environment = { SCR_UI_TEST_EXECUTABLE: "environment.exe", SCR_UI_TEST_DRIVER: "environment-driver.exe" };
  assert.deepEqual(parseSuiteArguments([], environment), { executable: "environment.exe", driver: "environment-driver.exe" });
  assert.deepEqual(parseSuiteArguments(["--executable", "checkout.exe"], environment), { executable: "checkout.exe", driver: "environment-driver.exe" });
  assert.deepEqual(parseSuiteArguments(["--executable", "checkout.exe", "--driver", "driver.exe"], {}), { executable: "checkout.exe", driver: "driver.exe" });
  assert.throws(() => parseSuiteArguments([], {}), /explicit executable/u);
  assert.throws(() => parseSuiteArguments([], { SCR_UI_TEST_EXECUTABLE: " " }), /explicit executable/u);
  assert.throws(() => parseSuiteArguments(["--executable", "checkout.exe"], {}), /explicit driver/u);
  assert.throws(() => parseSuiteArguments(["--driver"], environment), /Missing/u);
  assert.throws(() => parseSuiteArguments(["--driver", "first.exe", "--driver", "second.exe"], environment), /Duplicate/u);
  assert.throws(() => parseSuiteArguments(["--driver", "driver.exe\n"], environment), /control characters/u);
  assert.throws(() => parseSuiteArguments(["--driver", "driver.mjs"], environment), /Windows .exe/u);
  for (const argument of ["--scenario", "--hold", "--profile", "--output", "--", "installed"]) {
    assert.throws(() => parseSuiteArguments([argument], environment), /Unsupported/u);
  }
});

test("suite CLI fails explicitly when inputs are absent instead of reporting a skipped pass", () => {
  const result = invokeSuite([]);
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /acceptance was not run/u);
  assert.doesNotMatch(result.stdout, /Starting Tauri UI acceptance/u);
});

test("suite CLI attempts both fixed scenarios and preserves failure without launching an application", () => {
  // Nonexistent paths guarantee the existing launcher's pre-spawn guard rejects on Windows.
  // Other platforms reject the Windows requirement first; neither case starts a native window.
  const result = invokeSuite(["--executable", join(tmpdir(), `missing-checkout-${randomUUID()}.exe`),
    "--driver", join(tmpdir(), `missing-driver-${randomUUID()}.exe`)]);
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  const summary = result.stdout.split(/\r?\n/u).filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch { return null; }
  }).find((item) => item?.schemaVersion === "scr.tauri-ui-acceptance-suite/v1");
  assert.deepEqual(summary, { schemaVersion: "scr.tauri-ui-acceptance-suite/v1", interrupted: false,
    results: [{ scenario: "core", status: "failed" }, { scenario: "startup-failure", status: "failed" }] });
  assert.ok(result.stdout.indexOf("Starting Tauri UI acceptance: core") < result.stdout.indexOf("Starting Tauri UI acceptance: startup-failure"));
  assert.match(result.stderr, /Tauri UI acceptance failed: core, startup-failure/u);
});
