import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

import { runAcceptance } from "./run-ui-acceptance.mjs";

const USAGE = "Use --executable <checkout.exe> --driver <msedgedriver.exe>, or set SCR_UI_TEST_EXECUTABLE and SCR_UI_TEST_DRIVER.";
const SCENARIOS = [
  { name: "core", path: fileURLToPath(new URL("./ui-acceptance-core.mjs", import.meta.url)) },
  { name: "startup-failure", path: fileURLToPath(new URL("./ui-acceptance-startup-failure.mjs", import.meta.url)) },
];

export function parseSuiteArguments(argv, environment = process.env) {
  const supplied = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag !== "--executable" && flag !== "--driver") {
      throw new Error(`Unsupported acceptance suite argument: ${flag}. ${USAGE}`);
    }
    if (supplied.has(flag)) throw new Error(`Duplicate acceptance suite argument: ${flag}.`);
    const value = argv[++index];
    if (typeof value !== "string" || value.startsWith("--")) throw new Error(`Missing ${flag} value. ${USAGE}`);
    supplied.set(flag, value);
  }
  const options = {
    executable: supplied.get("--executable") ?? environment.SCR_UI_TEST_EXECUTABLE,
    driver: supplied.get("--driver") ?? environment.SCR_UI_TEST_DRIVER,
  };
  for (const [name, value] of Object.entries(options)) {
    if (typeof value !== "string" || !value.trim()) {
      throw new Error(`An explicit ${name} is required; acceptance was not run. ${USAGE}`);
    }
    if (/[\u0000-\u001f\u007f]/u.test(value) || !/\.exe$/iu.test(value)) {
      throw new Error(`The explicit ${name} must be a Windows .exe path without control characters.`);
    }
  }
  return options;
}

/** Fixed native scenarios; each launcher retains its existing ownership and cleanup guards. */
export async function runAcceptanceSuite(options) {
  const results = [];
  const failures = [];
  let interrupted = false;
  const onInterrupt = () => { interrupted = true; };
  process.once("SIGINT", onInterrupt);
  process.once("SIGTERM", onInterrupt);
  try {
    for (const scenario of SCENARIOS) {
      if (interrupted) break;
      console.log(`Starting Tauri UI acceptance: ${scenario.name}`);
      try {
        const result = await runAcceptance({
          executable: options.executable,
          driver: options.driver,
          scenario: scenario.path,
          hold: false,
        });
        results.push({ scenario: scenario.name, status: "passed", runId: result.runId });
      } catch (error) {
        failures.push(error);
        results.push({ scenario: scenario.name, status: "failed" });
        console.error(`Tauri UI acceptance ${scenario.name} failed: ${error instanceof Error ? error.message : "unknown failure"}`);
      }
    }
  } finally {
    process.removeListener("SIGINT", onInterrupt);
    process.removeListener("SIGTERM", onInterrupt);
  }
  console.log(JSON.stringify({ schemaVersion: "scr.tauri-ui-acceptance-suite/v1", interrupted, results }));
  if (interrupted) throw new Error("Tauri UI acceptance was interrupted; remaining scenarios were not started.");
  if (failures.length > 0) {
    throw new AggregateError(failures, `Tauri UI acceptance failed: ${results.filter((item) => item.status === "failed").map((item) => item.scenario).join(", ")}.`);
  }
  return results;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await runAcceptanceSuite(parseSuiteArguments(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Tauri UI acceptance suite failed.");
    process.exitCode = 1;
  }
}
