import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { createServer as createHttpServer } from "node:http";
import "./ui-acceptance-faults.test.mjs";
import "./ui-acceptance-frame-observation.test.mjs";
import "./ui-acceptance-suite.test.mjs";
import "./ui-acceptance-profile.test.mjs";
import "./ui-acceptance-window-size.test.mjs";
import "./ui-acceptance-native-window.test.mjs";
import "./ui-acceptance-task-window-native.test.mjs";
import "./ui-acceptance-native-controls.test.mjs";
import { connectMcp, fixtureAcknowledgementSequence, observeExplicitAcknowledgement, verifyOperatorInboxEnvelope } from "./ui-acceptance-protocol.mjs";

import {
  ACCEPTANCE_ROOT_ENV, ACCEPTANCE_SCHEMA, acceptanceEnvironment, cleanupAcceptanceStorage,
  createAcceptanceRun, requestAcceptanceStop, sealTaskFixture, verifyAcceptanceExecutable,
  verifyAcceptanceReadiness, verifyOwnedRun,
} from "./ui-acceptance-environment.mjs";
import { parseArguments } from "./run-ui-acceptance.mjs";
import { ownershipProbeScript, startWebViewDriver, unusedLoopbackPort, verifyOwnedWebView2, waitForOwnedProcessesExit } from "./ui-acceptance-webdriver.mjs";

async function fixture(context) {
  const parent = await mkdtemp(join(tmpdir(), "tauri-acceptance-unit-"));
  context.after(() => rm(parent, { recursive: true, force: true }));
  return { parent, run: await createAcceptanceRun(parent, 43123) };
}

test("new runs receive distinct, empty directories and strip inherited runtime authority", async (context) => {
  const { parent, run } = await fixture(context);
  const other = await createAcceptanceRun(parent, 43124);
  assert.notEqual(run.root, other.root);
  await verifyOwnedRun(run, { fresh: true });
  const environment = acceptanceEnvironment(run, {
    SystemRoot: "system-root", Path: "trusted-path", AppData: "production-appdata",
    scr_runtime_registered_connection_owner: "1", SCR_CONTROL_SESSION_SECRET: "must-not-propagate",
    SCR_SMOKE_REPORT_PATH: "external-report", SCR_RUNTIME_CANDIDATE_UPDATE_ROOT: "production-candidate",
    WebView2_User_Data_Folder: "production-webview", WEBVIEW2_BROWSER_EXECUTABLE_FOLDER: "other-runtime",
    NODE_OPTIONS: "inherited-options", NODE_PATH: "inherited-modules",
  });
  assert.equal(environment.SystemRoot, "system-root");
  assert.equal(environment.Path, "trusted-path");
  assert.equal(environment[ACCEPTANCE_ROOT_ENV], run.root);
  assert.equal(environment.SCR_USER_DATA_PATH, join(run.root, "runtime"));
  assert.equal(environment.SCR_WORKSPACE_ROOT, join(run.root, "workspace"));
  assert.equal(environment.SCR_RUNTIME_CANDIDATE_UPDATE_ROOT, join(run.root, "runtime-updates"));
  assert.equal(environment.WEBVIEW2_USER_DATA_FOLDER, join(run.root, "webview"));
  assert.equal(environment.APPDATA, join(run.root, "appdata"));
  assert.equal(environment.LOCALAPPDATA, join(run.root, "localappdata"));
  assert.equal(environment.TEMP, join(run.root, "temp"));
  assert.equal(environment.TMP, join(run.root, "temp"));
  const serialized = JSON.stringify(environment);
  for (const forbidden of ["production", "must-not-propagate", "external-report", "other-runtime", "inherited-"]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
  assert.equal(Object.hasOwn(environment, "scr_runtime_registered_connection_owner"), false);
});

test("reuse, mismatched ownership and links are rejected without touching their contents", async (context) => {
  const { parent, run } = await fixture(context);
  const external = join(parent, "external-profile");
  await mkdir(external);
  await writeFile(join(external, "keep"), "unrelated");
  await writeFile(join(run.root, "runtime", "existing"), "preserve");
  await assert.rejects(verifyOwnedRun(run, { fresh: true }), /empty/u);
  await assert.rejects(cleanupAcceptanceStorage({ ...run, runId: "wrong" }, { processExited: true }), /ownership/u);
  await rm(join(run.root, "webview"), { recursive: true });
  await symlink(external, join(run.root, "webview"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(verifyOwnedRun(run), /links/u);
  await assert.rejects(cleanupAcceptanceStorage(run, { processExited: true }), /links/u);
  assert.equal(await readFile(join(external, "keep"), "utf8"), "unrelated");
  assert.equal(await readFile(join(run.root, "runtime", "existing"), "utf8"), "preserve");
});

test("cleanup requires observed exit and retains readiness evidence outside disposable profiles", async (context) => {
  const { run } = await fixture(context);
  await writeFile(join(run.root, "ready.json"), "evidence");
  await assert.rejects(cleanupAcceptanceStorage(run), /exit/u);
  await requestAcceptanceStop(run);
  assert.equal(await readFile(join(run.root, "stop"), "utf8"), run.runId);
  await assert.rejects(requestAcceptanceStop(run), /EEXIST/u);
  await cleanupAcceptanceStorage(run, { processExited: true });
  assert.equal(await readFile(join(run.root, "ready.json"), "utf8"), "evidence");
  await assert.rejects(readFile(join(run.root, "runtime", "anything")), /ENOENT/u);
});

test("only a closed, sealed Task database may be prepared before launching", async (context) => {
  const { run } = await fixture(context);
  const database = join(run.root, "runtime", "tasks.sqlite");
  await writeFile(database, "SQLite format 3\0synthetic-fixture");
  await assert.rejects(verifyOwnedRun(run, { fresh: true }), /empty/u);
  await sealTaskFixture(run);
  await verifyOwnedRun(run, { fresh: true });
  await writeFile(join(run.root, "runtime", "tasks.sqlite-wal"), "not-closed");
  await assert.rejects(sealTaskFixture(run), /closed Task/u);
  await rm(join(run.root, "runtime", "tasks.sqlite-wal"));
  await writeFile(database, "SQLite format 3\0changed-fixture");
  await assert.rejects(verifyOwnedRun(run, { fresh: true }), /sealed/u);
});

test("launch refuses old binaries and paths outside this checkout even when names match", async (context) => {
  const { parent } = await fixture(context);
  const project = join(parent, "project");
  const target = join(project, "src-tauri", "target", "debug");
  await mkdir(target, { recursive: true });
  const executable = join(target, "sovereign-desktop-tauri.exe");
  await writeFile(executable, Buffer.alloc(2048));
  await assert.rejects(verifyAcceptanceExecutable(executable, project), /Rebuild/u);
  const supported = Buffer.concat([Buffer.alloc(2048), Buffer.from(`${ACCEPTANCE_ROOT_ENV}\0${ACCEPTANCE_SCHEMA}`)]);
  await writeFile(executable, supported);
  const result = await verifyAcceptanceExecutable(executable, project);
  assert.match(result.sha256, /^[a-f0-9]{64}$/u);
  const installed = join(parent, "SovereignCodeRuntime.exe");
  await writeFile(installed, supported);
  await assert.rejects(verifyAcceptanceExecutable(installed, project), /checkout/u);
});

test("readiness is bound to this run, process and every isolated store", async (context) => {
  const { run } = await fixture(context);
  const report = { ok: true, uiReady: true, state: { phase: "running" },
    resources: { processes: [{ role: "desktop-main", processId: 12345 }, { role: "runtime-host", processId: 12346 }] }, uiAcceptance: {
    schemaVersion: ACCEPTANCE_SCHEMA, runId: run.runId, processId: 12345,
    guardianEnabled: false, singleInstanceEnabled: false, registeredConnectionOwner: false,
    systemAutostartAvailable: false, runtimeDataDirectory: join(run.root, "runtime"),
    webviewDataDirectory: join(run.root, "webview"), runtimeUpdateDirectory: join(run.root, "runtime-updates"),
    workspaceDirectory: join(run.root, "workspace"), debuggerAddress: "127.0.0.1:43123",
  } };
  assert.equal(verifyAcceptanceReadiness(run, report, 12345), true);
  assert.equal(verifyAcceptanceReadiness(run, report, 54321), false);
  assert.equal(verifyAcceptanceReadiness(run, { ...report, resources: { processes: [] } }, 12345), false);
  for (const [key, value] of Object.entries({ guardianEnabled: true, registeredConnectionOwner: true,
    webviewDataDirectory: "production-profile", runtimeUpdateDirectory: "production-updates", runId: "another-run" })) {
    assert.equal(verifyAcceptanceReadiness(run, { ...report, uiAcceptance: { ...report.uiAcceptance, [key]: value } }, 12345), false, key);
  }
});

test("a failed driver launch reaps its own child before rejecting without creating a browser session", {
  timeout: 10_000,
}, async () => {
  await assert.rejects(startWebViewDriver(process.execPath, `127.0.0.1:${await unusedLoopbackPort()}`, process.env),
    /Edge WebDriver could not start/u);
});

test("the launcher requires explicit executable/driver and cannot accept a cleanup target", () => {
  assert.throws(() => parseArguments([]), /explicit/u);
  assert.throws(() => parseArguments(["--executable", "build.exe", "--driver", "driver.exe", "--output", "foreign"]), /Use/u);
  assert.deepEqual(parseArguments(["--executable", "build.exe", "--driver", "driver.exe", "--hold"]), {
    executable: "build.exe", driver: "driver.exe", hold: true,
  });
});

test("debugger ownership probing rejects unsafe identities and emits only proof fields", () => {
  assert.throws(() => ownershipProbeScript(0, 43123, "profile"), /Invalid/u);
  assert.throws(() => ownershipProbeScript(1234, 0, "profile"), /Invalid/u);
  assert.throws(() => ownershipProbeScript(1234, 43123, "profile\nforeign"), /Invalid/u);
  const script = ownershipProbeScript(1234, 43123, "C:\\owned\\runner's profile", {
    parentProcessId: 5678, executable: "C:\\owned\\app.exe", startedAfter: "2026-01-01T00:00:00.000Z",
  });
  assert.match(script, /Get-NetTCPConnection -State Listen -LocalPort 43123/u);
  assert.match(script, /currentProcessId -eq 1234/u);
  assert.match(script, /runner''s profile/u);
  assert.match(script, /browserProcessId = \$browserProcessId; profileMatches = \$true/u);
  assert.equal(script.includes("CommandLine |"), false);
});

test("Windows rejects an actual loopback listener that is not an owned WebView2 descendant", {
  skip: process.platform !== "win32", timeout: 30_000,
}, async (context) => {
  const { run } = await fixture(context);
  const server = createServer();
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  try {
    await assert.rejects(verifyOwnedWebView2(process.pid, server.address().port, join(run.root, "webview"), acceptanceEnvironment(run), {
      parentProcessId: process.ppid, executable: process.execPath, startedAfter: new Date().toISOString(),
    }),
      (error) => error.code === "WEBVIEW2_FOREIGN_DEBUGGER");
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("Windows retains the profile when a PID now has a different creation time", {
  skip: process.platform !== "win32", timeout: 20_000,
}, async (context) => {
  const { run } = await fixture(context);
  const proof = await waitForOwnedProcessesExit([{ processId: process.pid, startedAt: "2000-01-01T00:00:00.0000000Z" }], acceptanceEnvironment(run));
  assert.deepEqual(proof, { exited: false, reason: "identity-changed" });
});

const message = {
  id: "fixture-message", taskId: "fixture-task", sequence: 2, role: "user",
  agentId: null, agentName: null, content: "Isolated fixture instruction.",
  createdAt: "2026-01-01T00:00:00.000Z", acknowledgedAt: null,
};
const completeConversation = messages => ({ messages, messagesTruncated: false });
const metadata = { workspaceId: "fixture-workspace", relativePath: "archive-project", type: "directory", bytes: 0 };

function envelope(userMessage = message) {
  const inbox = { totalPendingUserMessageCount: 1, entries: [{ task: { id: userMessage.taskId }, pendingUserMessages: [userMessage] }] };
  return {
    content: [{
      type: "text",
      text: [JSON.stringify(metadata, null, 2), "SOVEREIGN_TASK_INBOX", "Operator fixture notice.",
        "Explicit acknowledgement is separate.", JSON.stringify(inbox, null, 2)].join("\n\n"),
    }],
    structuredContent: { schemaVersion: "scr.mcp-tool-result/v2", result: metadata, operatorInbox: inbox },
  };
}

test("protocol: the loopback MCP client preserves raw JSON/SSE inbox envelopes and never auto-acks or retries tools", async (context) => {
  const calls = [], headers = [];
  const server = createHttpServer(async (request, response) => {
    if (request.method === "DELETE") { calls.push("DELETE"); response.writeHead(204).end(); return; }
    let body = "";
    for await (const chunk of request) body += chunk;
    const rpc = JSON.parse(body);
    calls.push(rpc.method === "tools/call" ? rpc.params.name : rpc.method);
    headers.push(request.headers["mcp-session-id"] ?? null);
    if (rpc.method === "notifications/initialized") { response.writeHead(202).end(); return; }
    if (rpc.method === "initialize") {
      response.writeHead(200, { "content-type": "application/json", "mcp-session-id": "isolated-protocol-fixture" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { protocolVersion: "2025-06-18", capabilities: {} } }));
      return;
    }
    const result = rpc.params.name === "files.read" ? { isError: true, content: [{ type: "text", text: "private-fixture-detail" }] } : envelope();
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`: heartbeat\n\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result })}\n\n`);
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  context.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const client = await connectMcp({ target: "local", serialized: JSON.stringify({ transport: {
    url: `http://127.0.0.1:${server.address().port}/mcp`, headers: { Authorization: "Bearer synthetic-acceptance-fixture" },
  } }) });
  try {
    const raw = await client.toolRaw("files.metadata", { path: "archive-project" });
    assert.deepEqual(raw, envelope());
    assert.deepEqual(verifyOperatorInboxEnvelope(raw, message), {
      taskId: message.taskId, messageId: message.id, sequence: message.sequence,
      structuredInbox: true, textNotice: true, primaryResultPreserved: true, acknowledgesMessage: false,
    });
    assert.deepEqual(await client.tool("files.metadata", { path: "archive-project" }), metadata);
    await assert.rejects(client.toolRaw("files.read", { path: "missing.txt" }), error => {
      assert.equal(error.code, "ACCEPTANCE_MCP_TOOL_REJECTED");
      assert.equal(error.message.includes("private-fixture-detail"), false);
      return true;
    });
  } finally { await client.close(); }
  assert.deepEqual(calls, ["initialize", "notifications/initialized", "files.metadata", "files.metadata", "files.read", "DELETE"]);
  assert.equal(headers[0], null);
  assert.ok(headers.slice(1).every(value => value === "isolated-protocol-fixture"));
});

test("protocol: ordinary inbox evidence rejects missing, divergent or primary-result-replacing representations", () => {
  const missingText = envelope(); missingText.content[0].text = JSON.stringify(metadata);
  assert.throws(() => verifyOperatorInboxEnvelope(missingText, message), /inbox notice/u);
  const missingStructured = envelope(); delete missingStructured.structuredContent.operatorInbox;
  assert.throws(() => verifyOperatorInboxEnvelope(missingStructured, message), /representations/u);
  const divergent = envelope(); divergent.structuredContent.operatorInbox.totalPendingUserMessageCount = 2;
  assert.throws(() => verifyOperatorInboxEnvelope(divergent, message), /representations/u);
  const replaced = envelope(); replaced.content[0].text = replaced.content[0].text.replace(
    JSON.stringify(metadata, null, 2), JSON.stringify({ replaced: true }),
  );
  assert.throws(() => verifyOperatorInboxEnvelope(replaced, message), /result changed/u);
  const duplicated = envelope(); duplicated.content.push({ ...duplicated.content[0] });
  assert.throws(() => verifyOperatorInboxEnvelope(duplicated, message), /duplicated/u);
  const split = envelope();
  const separator = split.content[0].text.indexOf("\n\nSOVEREIGN_TASK_INBOX");
  split.content = [
    { type: "text", text: split.content[0].text.slice(0, separator) },
    { type: "text", text: split.content[0].text.slice(separator + 2) },
  ];
  assert.throws(() => verifyOperatorInboxEnvelope(split, message), /inbox notice/u);
});

test("protocol: a following coordination notice preserves the merged operator evidence", () => {
  const raw = envelope();
  raw.content[0].text += "\n\nSOVEREIGN_TASK_COORDINATION\n\nAdvisory fixture notice.\n\n" +
    JSON.stringify({ advisory: true, messages: [] });
  assert.equal(verifyOperatorInboxEnvelope(raw, message).primaryResultPreserved, true);
});

test("protocol: inbox delivery must identify the original unacknowledged task/message/sequence", () => {
  for (const changes of [
    { taskId: "another-task" }, { id: "another-message" }, { sequence: 3 },
    { role: "assistant" }, { content: "Other content" }, { acknowledgedAt: "2026-01-01T00:00:01.000Z" },
  ]) assert.throws(() => verifyOperatorInboxEnvelope(envelope({ ...message, ...changes }), message), /exact unacknowledged/u);
  assert.equal(message.acknowledgedAt, null);
});

test("protocol: fixture watermark refuses another pending user message and never advances to a newer one", () => {
  const older = { ...message, id: "older", sequence: 1 };
  const newer = { ...message, id: "newer", sequence: 3 };
  assert.throws(() => fixtureAcknowledgementSequence({ messages: [message], messagesTruncated: true }, message), /complete conversation/u);
  assert.throws(() => fixtureAcknowledgementSequence({ messages: [message] }, message), /complete conversation/u);
  assert.throws(() => fixtureAcknowledgementSequence(completeConversation([older, message]), message), /unexpected/u);
  assert.throws(() => fixtureAcknowledgementSequence(completeConversation([{ ...message, id: "same-content-other-id" }]), message), /unexpected/u);
  assert.throws(() => fixtureAcknowledgementSequence(completeConversation([{ ...message, taskId: "other-task" }]), message), /own fixture/u);
  assert.throws(() => fixtureAcknowledgementSequence(completeConversation([{ ...message, acknowledgedAt: "already-acknowledged" }]), message), /unexpected/u);
  assert.equal(fixtureAcknowledgementSequence(completeConversation([message, newer]), message), message.sequence);
  assert.equal(newer.acknowledgedAt, null);
});

test("protocol: ack timing begins at explicit acknowledgement and waits for the original receipt predicate", async () => {
  let release, reads = 0, acknowledged = 0;
  const result = observeExplicitAcknowledgement({
    acknowledge: () => { acknowledged += 1; return new Promise(resolve => { release = resolve; }); },
    readReceipt: async () => { reads += 1; return reads === 1 ? null : { messageId: message.id, acknowledged: true }; },
  });
  await Promise.resolve();
  assert.equal(reads, 0);
  release();
  const observed = await result;
  assert.deepEqual(observed.receipt, { messageId: message.id, acknowledged: true });
  assert.equal(acknowledged, 1);
  assert.equal(observed.timing.pollAttempts, 2);
  assert.equal(observed.timing.pollIntervalMs, 100);
  assert.equal(observed.timing.kind, "client-monotonic-polling-upper-bound");
  assert.ok(observed.timing.ackRequestToObservedDomMs >= observed.timing.ackResponseToObservedDomMs);
  assert.ok(observed.timing.ackResponseToObservedDomMs >= 0);
  assert.ok(Number.isFinite(Date.parse(observed.timing.domReceiptObservedAt)));
  assert.equal(Object.hasOwn(observed.timing, "deliveredAt"), false);
});

test("protocol: failed or cancelled acknowledgement never polls a success receipt or retries", async () => {
  let acknowledgements = 0, reads = 0;
  const actions = {
    acknowledge: async () => { acknowledgements += 1; throw new Error("synthetic failure"); },
    readReceipt: async () => { reads += 1; return true; },
  };
  await assert.rejects(observeExplicitAcknowledgement(actions), /synthetic failure/u);
  await assert.rejects(observeExplicitAcknowledgement({ ...actions, signal: AbortSignal.abort() }), /cancelled/u);
  assert.equal(acknowledgements, 1);
  assert.equal(reads, 0);
});
