import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { containedPath } from "./ui-acceptance-fixture.mjs";
import { connectMcp } from "./ui-acceptance-protocol.mjs";
import { requireValue, testId } from "./ui-acceptance-browser.mjs";

function retained(detail) {
  return { id: detail.task.id, projectId: detail.task.projectId, title: detail.task.title,
    status: detail.task.status, source: detail.task.source,
    agentId: detail.task.agent.id, principalId: detail.task.agent.principalId,
    messages: detail.messages };
}

/** All records belong to this isolated run. Mutations use real UI controls and native IPC. */
export async function verifyTaskOrganization(context) {
  const { ui, fixture, directory, signal, wait, check, capture } = context;
  const projectRoot = containedPath(directory, join(fixture.workspaceDirectory, "organization-project"));
  await mkdir(projectRoot, { recursive: false });
  const agentId = "ui-acceptance-organization";
  const client = await connectMcp(await ui.control("connection.bundle"), signal);
  const tasks = [];
  try {
    for (const [index, title] of ["Archive source fixture", "Archive target fixture", "Protected unread fixture"].entries()) {
      const task = await client.tool("tasks.create", { projectRoot, projectName: "Organization acceptance",
        title, category: "testing", status: "succeeded", agentId, agentName: "Organization fixture Agent",
        summary: "Isolated native task organization fixture.", idempotencyKey: fixture.runId + "-organization-" + index });
      await client.tool("tasks.message.send", { taskId: task.id, agentId, agentName: "Organization fixture Agent",
        content: "Retained original history " + index + " for " + fixture.runId });
      tasks.push(task);
    }
  } finally { await client.close(); }
  const [source, target, protectedTask] = tasks;
  const detail = id => ui.control("tasks.get", { taskId: id, messageLimit: 100 });
  await ui.control("tasks.message.user", { taskId: protectedTask.id, content: "Keep this unread instruction " + fixture.runId });
  const before = new Map(await Promise.all(tasks.map(async task => [task.id, retained(await detail(task.id))])));
  const sameHistory = async task => JSON.stringify(retained(await detail(task.id))) === JSON.stringify(before.get(task.id));
  const row = id => '[data-testid="task-history-row"][data-task-id="' + id + '"]';
  const dismissSuccess = async expected => {
    const button = await wait(() => ui.read([
      "const toast=$allVisible('.sv-toast[data-tone=\"success\"][role=\"status\"]').find(e=>",
      "arguments[0].includes(e.querySelector('.sv-toast-text > span')?.textContent));",
      "return toast?.querySelector('button[aria-label=\"Dismiss notification\"],button[aria-label=\"关闭通知\"]')??null;",
    ].join("\n"), expected), "successful organization notification");
    await ui.pointer(button);
    await wait(() => ui.read([
      "return !$allVisible('.sv-toast[data-tone=\"success\"][role=\"status\"]').some(e=>",
      "arguments[0].includes(e.querySelector('.sv-toast-text > span')?.textContent));",
    ].join("\n"), expected), "organization notification dismissed by its real button");
  };
  const openOrganization = async mode => {
    await ui.navigate("tasks");
    if (!await ui.element(testId("task-organize-done"))) {
      await wait(() => ui.element(testId("task-organize-start")), "task organization entry");
      await ui.pointer(testId("task-organize-start"));
    }
    await ui.pointer(testId("task-organization-" + mode));
    await wait(() => ui.element(testId("task-organization-project")), "organization project selector");
    await ui.choose(testId("task-organization-project"), source.projectId);
    await wait(() => ui.element(testId(mode === "archive" ? "task-archive-preview" : "task-archive-history")),
      "native organization " + mode + " view");
  };
  const archive = async (ids, suffix) => {
    await openOrganization("archive");
    const preview = await wait(() => ui.read([
      "const root=$visible('[data-testid=task-archive-preview]');if(!root)return null;",
      "const rows=[...root.querySelectorAll('[data-testid=task-organization-item]')].map(e=>",
      "({id:e.dataset.taskId,eligible:e.dataset.eligible==='true',text:e.textContent}));",
      "const eligible=rows.filter(e=>e.eligible).map(e=>e.id).sort();",
      "return JSON.stringify(eligible)===JSON.stringify(arguments[0])?rows:null;",
    ].join("\n"), [...ids].sort()), "explicit eligible archive preview");
    check("organization-preview-protects-unread-" + suffix,
      preview.some(item => item.id === protectedTask.id && !item.eligible));
    await wait(() => ui.read("return $visible('[data-testid=task-archive-apply]')?.disabled===false;"),
      "native archive action enabled");
    await ui.pointer(testId("task-archive-apply"));
    await wait(async () => (await Promise.all(ids.map(detail))).every(value => typeof value.task.archivedAt === "string"),
      "native archive persisted");
    await dismissSuccess([`${ids.length} tasks archived.`, `已归档 ${ids.length} 项任务。`]);
    check("organization-archive-retains-history-" + suffix,
      (await Promise.all(tasks.map(sameHistory))).every(Boolean));
    return preview;
  };

  const emptyPage = await ui.control("tasks.snapshot", { offset: 0, limit: 50, archiveFilter: "archived" });
  requireValue(emptyPage.totalTaskCount === 0 && emptyPage.limit === 0 && emptyPage.nextOffset === null,
    "The isolated organization history is not empty before the fixture.");
  await openOrganization("history");
  const emptyHistory = await wait(() => ui.read([
    "const root=$visible('[data-testid=task-archive-history]');if(!root)return null;",
    "const text=root.textContent;if(!text.includes('No archived tasks in the loaded records.')&&!text.includes('已加载的记录中没有归档任务。'))return null;",
    "return {rows:root.querySelectorAll('[data-testid=task-history-row]').length,",
    "error:text.includes('History could not be loaded.')||text.includes('历史没能加载')};",
  ].join("\n")), "empty native archived history");
  check("organization-empty-history-is-readable", emptyHistory.rows === 0 && !emptyHistory.error);

  const preview = await archive([source.id, target.id], "initial");
  check("organization-project-preview-covers-three-records", preview.length === 3);
  const protectedAfter = await detail(protectedTask.id);
  check("organization-unread-task-stays-unarchived", protectedAfter.task.archivedAt === null &&
    protectedAfter.messages.some(message => message.role === "user" && message.acknowledgedAt === null));

  await openOrganization("history");
  await wait(() => ui.element(row(source.id)), "source in archived history");
  check("organization-history-hides-unarchived-task",
    !await ui.element(row(protectedTask.id)) && !!await ui.element(row(target.id)));
  await capture("task-organization-archived-history.png", { projectId: source.projectId, taskIds: tasks.map(task => task.id) });
  await ui.pointer(row(source.id) + " " + testId("task-history-open"));
  await wait(() => ui.read("return $visible('[data-testid=task-conversation]')?.dataset.taskId===arguments[0]&&!!$visible('[data-testid=task-archived-notice]');", source.id),
    "archived original conversation");
  check("organization-archived-conversation-is-read-only", !await ui.element(testId("message-input")));
  await capture("task-organization-read-only.png", { taskId: source.id });
  await ui.pointer(testId("task-archived-restore"));
  await wait(async () => (await detail(source.id)).task.archivedAt === null, "restore original task");
  await wait(() => ui.element(testId("message-input")), "composer after explicit restore");
  await dismissSuccess(["Task restored with its recorded outcome.", "任务已恢复，原结束状态保留。"]);
  check("organization-restore-preserves-original-state", await sameHistory(source));
  await archive([source.id], "after-restore");

  await openOrganization("history");
  await wait(() => ui.element(row(source.id)), "source for duplicate relation");
  await ui.pointer(row(source.id) + " " + testId("task-history-link"));
  await wait(() => ui.element(testId("task-link-dialog")), "explicit duplicate relation dialog");
  await ui.choose(testId("task-link-target"), target.id);
  await wait(() => ui.read("return $visible('[data-testid=task-link-apply]')?.disabled===false;"),
    "reviewed duplicate relation enabled");
  await capture("task-organization-link-preview.png", { sourceTaskId: source.id, targetTaskId: target.id });
  await ui.pointer(testId("task-link-apply"));
  await wait(async () => (await detail(source.id)).task.mergedIntoTaskId === target.id, "duplicate relation persisted");
  await dismissSuccess(["Tasks linked. Each record is kept.", "任务已关联，两边记录分别保留。"]);
  check("organization-link-keeps-both-identities-and-messages", await sameHistory(source) && await sameHistory(target));
  await wait(() => ui.element(row(source.id) + " " + testId("task-history-main")), "linked main task action");
  await ui.pointer(row(source.id) + " " + testId("task-history-main"));
  await wait(() => ui.read("return $visible('[data-testid=task-conversation]')?.dataset.taskId===arguments[0];", target.id),
    "exact related target conversation");
  check("organization-relation-opens-exact-main-task", true);

  await openOrganization("history");
  await wait(() => ui.element(row(source.id)), "linked source restore");
  await ui.pointer(row(source.id) + " " + testId("task-history-restore"));
  const restored = await wait(async () => {
    const value = await detail(source.id);
    return value.task.archivedAt === null && value.task.mergedIntoTaskId === null ? value : null;
  }, "explicit restore removes organization relation");
  await dismissSuccess(["Task restored with its recorded outcome.", "任务已恢复，原结束状态保留。"]);
  check("organization-relation-is-reversible-without-restart",
    restored.task.status === "succeeded" && await sameHistory(source) && await sameHistory(target) && await sameHistory(protectedTask));
  await capture("task-organization-restored.png", { sourceTaskId: source.id });
  if (await ui.element(testId("task-organize-done"))) await ui.pointer(testId("task-organize-done"));
  requireValue(tasks.every(task => task.projectId === source.projectId), "Organization fixtures crossed project scope.");
  return { projectId: source.projectId, taskIds: tasks.map(task => task.id), initialPreview: preview,
    retainedOriginalIds: true, retainedOriginalMessages: true, unreadAcknowledged: false,
    archiveRestoreAndLinkVerifiedByNativeInput: true };
}
