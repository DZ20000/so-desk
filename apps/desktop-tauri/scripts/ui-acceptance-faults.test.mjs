import assert from "node:assert/strict";
import test from "node:test";
import { inspectUncertainHistory, installCommitThenReject } from "./ui-acceptance-uncertain.mjs";
import { ownedPageTarget } from "./ui-acceptance-cdp.mjs";
import { dynamicImports, uiReadyRequest } from "./ui-acceptance-startup-failure.mjs";

test("lost-reply injection commits only its exact task/content and preserves all other bridge calls", async () => {
  const writes = [];
  const api = { name: "owned", sendTaskUserMessage: async function (taskId, content) {
    writes.push({ taskId, content, receiver: this.name }); return { committed: true };
  } };
  const descriptor = Object.getOwnPropertyDescriptor(api, "sendTaskUserMessage");
  const fault = installCommitThenReject(api, "owned-task", "owned-content");
  assert.deepEqual(await api.sendTaskUserMessage("other-task", "owned-content"), { committed: true });
  assert.deepEqual(await api.sendTaskUserMessage("owned-task", "other-content"), { committed: true });
  await assert.rejects(api.sendTaskUserMessage("owned-task", "owned-content"), /after the real message commit/u);
  assert.deepEqual(fault.snapshot(), { calls: 1, commits: 1, restored: false });
  assert.equal(writes.length, 3);
  assert.ok(writes.every(write => write.receiver === "owned"));
  assert.equal(fault.restore(), true);
  assert.deepEqual(Object.getOwnPropertyDescriptor(api, "sendTaskUserMessage"), descriptor);
  assert.deepEqual(await api.sendTaskUserMessage("owned-task", "owned-content"), { committed: true });
});

test("fault injection neither hides an accidental replay nor changes a genuine write failure", async () => {
  let writes = 0;
  const api = { sendTaskUserMessage: async () => { writes += 1; } };
  const fault = installCommitThenReject(api, "task", "message");
  await assert.rejects(api.sendTaskUserMessage("task", "message"));
  await assert.rejects(api.sendTaskUserMessage("task", "message"));
  assert.equal(writes, 2);
  assert.deepEqual(fault.snapshot(), { calls: 2, commits: 2, restored: false });
  assert.equal(fault.restore(), true);
  const error = new Error("real transport rejected before persistence");
  api.sendTaskUserMessage = async () => { throw error; };
  const rejected = installCommitThenReject(api, "task", "message");
  await assert.rejects(api.sendTaskUserMessage("task", "message"), candidate => candidate === error);
  assert.deepEqual(rejected.snapshot(), { calls: 1, commits: 0, restored: false });
  assert.equal(rejected.restore(), true);
});

test("lost-reply injection refuses immutable bridges and refuses to overwrite a later owner", () => {
  const original = () => Promise.resolve();
  assert.throws(() => installCommitThenReject(Object.freeze({ sendTaskUserMessage: original }), "t", "c"), /not mutable/u);
  const readOnly = {};
  Object.defineProperty(readOnly, "sendTaskUserMessage", { value: original, configurable: true, writable: false });
  assert.throws(() => installCommitThenReject(readOnly, "t", "c"), /not mutable/u);
  assert.equal(readOnly.sendTaskUserMessage, original);
  const api = { sendTaskUserMessage: original };
  const fault = installCommitThenReject(api, "t", "c"), laterOwner = () => Promise.resolve("changed");
  api.sendTaskUserMessage = laterOwner;
  assert.equal(fault.restore(), false);
  assert.equal(api.sendTaskUserMessage, laterOwner);
});

test("lost-reply history preserves the complete creation baseline and accepts exactly one immutable target user addition", () => {
  const taskId = "owned-task", content = "owned lost-reply instruction";
  const created = { id: "creation", taskId, sequence: 1, role: "system", agentId: null, agentName: null,
    content: "Task created with status running.", createdAt: "2026-01-01T00:00:00.000Z", acknowledgedAt: null };
  const user = { ...created, id: "user-message", sequence: 2, role: "user", content, createdAt: "2026-01-01T00:00:01.000Z" };
  const history = messages => ({ task: { id: taskId, messageCount: messages.length }, messages,
    messagesTruncated: false, oldestMessageSequence: messages[0]?.sequence ?? null, newestMessageSequence: messages.at(-1)?.sequence ?? null });
  const baseline = history([created]);
  assert.equal(inspectUncertainHistory(baseline, history([{ ...created }]), taskId, content), null);
  assert.deepEqual(inspectUncertainHistory(baseline, history([created, user]), taskId, content), user);
  assert.deepEqual(inspectUncertainHistory(baseline, history([created, { ...user, deliveredAt: "later", readAt: "later" }]),
    taskId, content, user), { ...user, deliveredAt: "later", readAt: "later" });
  const rejected = [
    ["duplicate committed write", history([created, user, { ...user, id: "duplicate", sequence: 3 }])],
    ["baseline removed", history([user])],
    ["baseline content changed", history([{ ...created, content: "altered creation" }, user])],
    ["baseline sequence changed", history([{ ...created, sequence: 2 }, { ...user, sequence: 3 }])],
    ["wrong target content", history([created, { ...user, content: "different instruction" }])],
    ["wrong target role", history([created, { ...user, role: "assistant" }])],
    ["wrong target identity", history([created, { ...user, id: "replacement" }])],
    ["wrong target sequence", history([created, { ...user, sequence: 3 }])],
    ["changed request identity", history([created, { ...user, requestId: "replacement-request" }])],
    ["changed attachment identity", history([created, { ...user, attachments: [{ id: "replacement-ref" }] }])],
    ["wrong task", history([created, { ...user, taskId: "another-task" }])],
    ["duplicate message identity", history([created, { ...user, id: created.id }])],
    ["changed creation time", history([created, { ...user, createdAt: "2026-01-01T00:00:02.000Z" }])],
    ["implicit acknowledgement", history([created, { ...user, acknowledgedAt: "2026-01-01T00:00:03.000Z" }])],
    ["truncated current history", { ...history([created, user]), messagesTruncated: true }],
    ["incorrect total count", { ...history([created, user]), task: { id: taskId, messageCount: 3 } }],
  ];
  for (const [reason, current] of rejected) {
    assert.throws(() => inspectUncertainHistory(baseline, current, taskId, content, user), undefined, reason);
  }
  for (const invalidBaseline of [
    history([user]), history([{ ...created, content }]), { ...baseline, messagesTruncated: true },
  ]) assert.throws(() => inspectUncertainHistory(invalidBaseline, invalidBaseline, taskId, content));
  assert.deepEqual(baseline, history([created]));
});

test("CDP selection rejects other pages, ambiguous targets and endpoints outside its verified loopback", () => {
  const pageUrl = "http://tauri.localhost/index.html", address = "127.0.0.1:43123";
  const target = { type: "page", id: "A-12", url: pageUrl, webSocketDebuggerUrl: `ws://${address}/devtools/page/A-12` };
  assert.deepEqual(ownedPageTarget([target], address, pageUrl), { id: "A-12", url: target.webSocketDebuggerUrl });
  assert.throws(() => ownedPageTarget([target, target], address, pageUrl), /one exact/u);
  assert.throws(() => ownedPageTarget([{ ...target, url: "http://tauri.localhost/approval.html" }], address, pageUrl), /one exact/u);
  for (const endpoint of ["ws://127.0.0.1:43124/devtools/page/A-12", "ws://example.test:43123/devtools/page/A-12",
    `ws://user@${address}/devtools/page/A-12`, `ws://${address}/devtools/browser/A-12`, `${target.webSocketDebuggerUrl}?other=1`]) {
    assert.throws(() => ownedPageTarget([{ ...target, webSocketDebuggerUrl: endpoint }], address, pageUrl), /escaped/u);
  }
  assert.throws(() => ownedPageTarget([target], "127.0.0.1:65536", pageUrl), /port/u);
});

test("startup fault discovers exact same-origin lazy asset names without accepting traversal", () => {
  const source = `const module = await import("./main-abc123.js"); import('./bootstrap-987.js'); import("./main-abc123.js");`;
  assert.deepEqual(dynamicImports(source, "http://tauri.localhost/assets/main-entry.js"), [
    "http://tauri.localhost/assets/main-abc123.js", "http://tauri.localhost/assets/bootstrap-987.js",
  ]);
  assert.throws(() => dynamicImports(`import('../outside.js')`, "http://tauri.localhost/assets/main-entry.js"), /same-origin/u);
  assert.deepEqual(dynamicImports(`import(variable)`, "http://tauri.localhost/assets/main-entry.js"), []);
});

test("startup evidence includes only the real readiness payload and never IPC secrets or error text", () => {
  const payload = { appChildCount: 0, startupStage: "renderer", startupError: "private diagnostic",
    href: "private-url", title: "private-title", windowLabel: "main", rendererReleaseId: null,
    rendererActivationId: null };
  const result = uiReadyRequest("http://ipc.localhost/ui_ready", "POST", JSON.stringify({ payload, secret: "invoke-key" }));
  assert.deepEqual(result, { appChildCount: 0, startupStage: "renderer", hasStartupError: true, windowLabel: "main",
    rendererReleaseId: null, rendererActivationId: null });
  assert.doesNotMatch(JSON.stringify(result), /private|invoke-key/u);
  assert.equal(uiReadyRequest("http://ipc.localhost/control_call", "POST", "sensitive"), null);
  assert.equal(uiReadyRequest("http://ipc.localhost/ui_ready?other=1", "POST", "sensitive"), null);
  assert.throws(() => uiReadyRequest("http://ipc.localhost/ui_ready", "POST", undefined), /unavailable/u);
});

test("lost-reply fault wraps the actual request-identity endpoint and preserves other attachment sends", async () => {
  const writes = [];
  const api = {
    getTaskAttachmentCapabilities() {}, inspectTaskAttachments() {},
    sendTaskUserMessage: async () => { throw new Error("legacy path must not be used"); },
    sendTaskUserMessageWithAttachments: async function(input) { writes.push(input); return { committed: true, requestId: input.requestId }; },
  };
  const original = Object.getOwnPropertyDescriptor(api, "sendTaskUserMessageWithAttachments");
  const fault = installCommitThenReject(api, "target", "same");
  const input = { taskId: "target", content: "same", attachmentIds: [], requestId: "identity-one" };
  assert.deepEqual(await api.sendTaskUserMessageWithAttachments({ ...input, attachmentIds: ["ref"] }), { committed: true, requestId: "identity-one" });
  assert.deepEqual(await api.sendTaskUserMessageWithAttachments({ ...input, taskId: "other" }), { committed: true, requestId: "identity-one" });
  await assert.rejects(api.sendTaskUserMessageWithAttachments(input), /after the real message commit/u);
  assert.deepEqual(fault.snapshot(), { calls: 1, commits: 1, restored: false, method: "sendTaskUserMessageWithAttachments", requestIds: ["identity-one"] });
  assert.equal(writes.length, 3);
  assert.equal(fault.restore(), true);
  assert.deepEqual(Object.getOwnPropertyDescriptor(api, "sendTaskUserMessageWithAttachments"), original);
});
