import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { containedPath } from "./ui-acceptance-fixture.mjs";
import { fixtureAcknowledgementSequence, observeExplicitAcknowledgement, verifyOperatorInboxEnvelope } from "./ui-acceptance-protocol.mjs";
import { requireValue, samePath, testId } from "./ui-acceptance-browser.mjs";
import { verifyTaskBrowserScroll } from "./ui-acceptance-task-browser.mjs";
import { verifyAutomaticConversationScroll } from "./ui-acceptance-conversation-scroll.mjs";

export const taskSelected = (ui, taskId) => ui.read(`return $visible('[data-testid=task-conversation]')?.dataset.taskId===arguments[0];`, taskId);

export function readConversation(ui) {
  return ui.read(`
    const view=$visible('[data-testid=task-conversation]');
    const rows=[...(view?.querySelectorAll('[data-testid=task-message]')??[])];
    const intersects=body=>{
      if(!$isRendered(body))return false;
      const r=body.getBoundingClientRect();let l=Math.max(0,r.left),t=Math.max(0,r.top),b=Math.min(innerHeight,r.bottom),right=Math.min(innerWidth,r.right);
      for(let p=body.parentElement;p;p=p.parentElement){const s=getComputedStyle(p),pr=p.getBoundingClientRect();if(/auto|scroll|hidden|clip/.test(s.overflowY)){t=Math.max(t,pr.top);b=Math.min(b,pr.bottom);}if(/auto|scroll|hidden|clip/.test(s.overflowX)){l=Math.max(l,pr.left);right=Math.min(right,pr.right);}}
      return b>t&&right>l;
    };
    return {active:!!view,taskId:view?.dataset.taskId,rows:rows.map(row=>{
      const body=row.querySelector('[data-testid=message-body]'),receipt=row.querySelector('[data-testid=message-receipt]');
      return {id:row.dataset.messageId,taskId:row.dataset.taskId,sequence:Number(row.dataset.sequence),role:row.dataset.role,agentId:row.dataset.agentId??null,
        content:body?.textContent??'',author:row.querySelector('[data-testid=message-author]')?.textContent??'',
        pending:receipt?.dataset.receipt==='saved',acknowledged:receipt?.dataset.receipt==='acknowledged',acknowledgedAt:receipt?.dataset.acknowledgedAt??null,
        visible:intersects(body)};
    })};`);
}

export async function verifyConversationMessages({ui,mcp,heartbeat,live,agentId,fixture,wait,check,capture,signal}) {
  let ordinaryInboxVerification=null,acknowledgementTiming=null,stage='message-saved';
  try {
    stage = "message-saved";
    const content = "Acceptance instruction " + fixture.runId + ": continue verification. 继续验收。";
    const agentName = "Acceptance live Agent";
    const messageSnapshot = ({ id, taskId, sequence, role, agentId, agentName, content, createdAt }) =>
      ({ id, taskId, sequence, role, agentId, agentName, content, createdAt });
    await ui.fill(testId("message-input"), content);
    await wait(() => ui.read("return $visible('[data-testid=message-send]')?.disabled===false;"), "message send availability");
    await ui.pointer(testId("message-send"));
    const saved = await wait(async () => {
      const detail = await ui.control("tasks.get", { taskId: live.id, messageLimit: 100 });
      const message = detail.messages.findLast((item) => item.role === "user" && item.content === content);
      return message ? { detail, message } : null;
    }, "UI message persistence");
    const savedMessage = saved.message;
    const originalHistory = saved.detail.messages.map(messageSnapshot);
    const originalIds = new Set(originalHistory.map((message) => message.id));
    const savedView = await wait(async () => {
      const view = await readConversation(ui);
      const row = view.rows.find((item) => item.id === savedMessage.id);
      return view.active && row?.visible && row.taskId === live.id && row.role === "user" &&
        row.sequence === savedMessage.sequence && row.content === content && row.pending && !row.acknowledged ? view : null;
    }, "saved user message before Agent acknowledgement");
    check("ui-message-saved", savedView.active && savedMessage.taskId === live.id &&
      typeof savedMessage.id === "string" && savedMessage.id.length > 0 &&
      Number.isSafeInteger(savedMessage.sequence) && savedMessage.sequence > 0 &&
      typeof savedMessage.createdAt === "string" && Number.isFinite(Date.parse(savedMessage.createdAt)) &&
      savedMessage.acknowledgedAt === null);

    stage = "message-ordinary-tool-inbox";
    const rawMetadata = await mcp.toolRaw("files.metadata", { path: "archive-project" });
    const delivered = verifyOperatorInboxEnvelope(rawMetadata, savedMessage);
    const metadata = rawMetadata.structuredContent.result;
    requireValue(typeof metadata?.relativePath === "string", "Acceptance metadata omitted its contained relative path.");
    const metadataTarget = containedPath(fixture.workspaceDirectory, join(fixture.workspaceDirectory, metadata.relativePath));
    const directoryInfo = await lstat(fixture.archiveProjectRoot);
    check("ordinary-tool-result-preserved", delivered.primaryResultPreserved && metadata.type === "directory" &&
      typeof metadata.workspaceId === "string" && metadata.workspaceId.length > 0 &&
      samePath(metadataTarget, fixture.archiveProjectRoot) && directoryInfo.isDirectory() && !directoryInfo.isSymbolicLink() &&
      metadata.bytes === directoryInfo.size && metadata.modifiedAt === directoryInfo.mtime.toISOString());
    check("ordinary-tool-inbox-visible-ui-message", delivered.structuredInbox && delivered.textNotice);
    const afterOrdinaryTool = await ui.control("tasks.get", { taskId: live.id, messageLimit: 100 });
    const ordinaryPending = afterOrdinaryTool.messages.find((message) => message.id === savedMessage.id);
    check("ordinary-tool-inbox-is-not-acknowledgement", ordinaryPending?.acknowledgedAt === null &&
      JSON.stringify(messageSnapshot(ordinaryPending)) === JSON.stringify(messageSnapshot(savedMessage)));
    ordinaryInboxVerification = { sourceTool: "files.metadata", ...delivered, persistedReceiptStillPending: true };

    stage = "message-inbox-visible";
    const inbox = await mcp.tool("tasks.inbox", { taskLimit: 20, messageLimit: 20 });
    const inboxMessage = inbox.entries?.find((entry) => entry.task.id === live.id)?.pendingUserMessages
      .find((message) => message.id === savedMessage.id && message.sequence === savedMessage.sequence);
    const afterInbox = await ui.control("tasks.get", { taskId: live.id, messageLimit: 100 });
    const stillPending = afterInbox.messages.find((message) => message.id === savedMessage.id);
    check("mcp-inbox-visible-ui-message", inboxMessage?.role === "user" && inboxMessage.content === content &&
      inboxMessage.acknowledgedAt === null && stillPending?.acknowledgedAt === null &&
      JSON.stringify(messageSnapshot(stillPending)) === JSON.stringify(messageSnapshot(savedMessage)));

    stage = "message-explicit-ack";
    const acknowledgeThroughSequence = fixtureAcknowledgementSequence(afterInbox, savedMessage);
    const observedAcknowledgement = await observeExplicitAcknowledgement({
      signal,
      acknowledge: () => heartbeat({ acknowledgeThroughSequence }),
      readReceipt: async () => {
        const view = await readConversation(ui);
        const row = view.rows.find((item) => item.id === savedMessage.id);
        return view.active && row?.acknowledged && row.visible && !row.pending &&
          row.taskId === live.id && row.role === "user" && row.sequence === savedMessage.sequence &&
          row.content === content ? view : null;
      },
    });
    const acknowledgedView = observedAcknowledgement.receipt;
    // Read persistence after DOM observation so this extra IPC round trip does
    // not inflate the measured acknowledgement-response-to-UI interval.
    const acknowledged = await ui.control("tasks.get", { taskId: live.id, messageLimit: 100 });
    const acknowledgedMessage = acknowledged.messages.find((message) => message.id === savedMessage.id);
    check("explicit-mcp-acknowledgement-visible", acknowledgedView.rows.find(row => row.id === savedMessage.id)?.acknowledgedAt === acknowledgedMessage?.acknowledgedAt &&
      typeof acknowledgedMessage?.acknowledgedAt === "string" &&
      Number.isFinite(Date.parse(acknowledgedMessage.acknowledgedAt)) &&
      JSON.stringify(messageSnapshot(acknowledgedMessage)) === JSON.stringify(messageSnapshot(savedMessage)));
    acknowledgementTiming = { ...observedAcknowledgement.timing, taskId: live.id,
      messageId: savedMessage.id, sequence: savedMessage.sequence,
      serverAcknowledgedAt: acknowledgedMessage.acknowledgedAt };

    stage = "message-assistant-fixture-reply";
    // A deterministic protocol fixture, not LLM understanding or a natural Agent response.
    // Use the content actually returned to this same MCP Agent session by its inbox.
    const replyNonce = fixture.runId + ":" + savedMessage.id;
    const replyContent = [
      "Deterministic acceptance Agent echo [" + replyNonce + "]",
      inboxMessage.content,
      "Fixture verification only; this is not a model-generated reply.",
    ].join(" ");
    const sentReply = await mcp.tool("tasks.message.send", {
      taskId: live.id, content: replyContent, agentId, agentName,
    });
    const afterReply = await ui.control("tasks.get", { taskId: live.id, messageLimit: 100 });
    const replies = afterReply.messages.filter((message) => message.content === replyContent);
    const reply = replies[0];
    const retainedHistory = afterReply.messages.filter((message) => originalIds.has(message.id)).map(messageSnapshot);
    requireValue(replies.length === 1 && reply.taskId === live.id && reply.role === "assistant" &&
      reply.agentId === agentId && reply.agentName === agentName && !originalIds.has(reply.id) &&
      Number.isSafeInteger(reply.sequence) && reply.sequence > savedMessage.sequence &&
      sentReply.messages.some((message) => message.id === reply.id &&
        JSON.stringify(messageSnapshot(message)) === JSON.stringify(messageSnapshot(reply))),
    "Acceptance fixture assistant reply was not persisted with its original Agent identity.");
    const repliedView = await wait(async () => {
      const view = await readConversation(ui);
      const userIndex = view.rows.findIndex((row) => row.id === savedMessage.id);
      const replyIndex = view.rows.findIndex((row) => row.id === reply.id);
      const user = view.rows[userIndex], response = view.rows[replyIndex];
      return view.active && userIndex >= 0 && replyIndex > userIndex && response?.visible &&
        user.role === "user" && user.sequence === savedMessage.sequence && user.content === content &&
        response.taskId === live.id && response.role === "assistant" && response.sequence === reply.sequence &&
        response.content === replyContent && response.author === agentName ? view : null;
    }, "deterministic assistant fixture reply displayed after the original user message");
    check("assistant-fixture-reply-visible", repliedView.active &&
      JSON.stringify(retainedHistory) === JSON.stringify(originalHistory) &&
      afterReply.messages.findIndex((message) => message.id === savedMessage.id) <
        afterReply.messages.findIndex((message) => message.id === reply.id));
    check("one-native-send-one-user-message", afterReply.messages.filter((message) =>
      message.role === "user" && message.content === content).length === 1);
    await capture("message-fixture-reply.png", { verification: "deterministic-mcp-fixture-echo", naturalLanguageModelReply: false });


    stage = "message-automatic-scroll";
    const scrolling = await verifyAutomaticConversationScroll({ui,mcp,live,agentId,fixture,wait,check,capture});
    return {mode:"deterministic-mcp-fixture-echo",naturalLanguageModelReply:false,ordinaryInbox:ordinaryInboxVerification,acknowledgementTiming,scrolling,
      taskId:live.id,userMessageId:savedMessage.id,fixtureReplyId:reply.id};
  } catch(error) { throw new Error(`Conversation acceptance failed at ${stage}: ${error instanceof Error ? error.message : "unknown error"}`); }
}

export async function verifyTaskNavigation({ui,live,fixture,wait,check,capture}) {
  const homeEntry = `${testId("overview-live-tasks")} ${testId("task-entry")}[data-task-id="${live.id}"]`;
  await ui.navigate("tasks");
  await wait(() => ui.read("return !!$visible('[data-testid=task-list]');"), "task browser");
  const browserScroll=await verifyTaskBrowserScroll({ui,wait,check,capture});
  await ui.choose(testId("task-project-filter"), fixture.archiveProjectId);
  await ui.fill(testId("task-search"), "no matching acceptance record");
  await wait(() => ui.read("return $allVisible('[data-testid=task-list] [data-testid=task-entry]').length===0;"), "restrictive browser filters");
  const scopeBefore = await ui.control("state.get");
  const filterBefore = await ui.read("return {search:$visible('[data-testid=task-search]')?.value,project:$visible('[data-testid=task-project-filter]')?.dataset.value};");
  await ui.navigate("overview");
  const entry = await wait(() => ui.element(homeEntry), "live Home keyboard entry");
  await ui.keys(entry, "\uE007");
  await wait(() => taskSelected(ui, live.id), "exact task after native Enter");
  check("home-keyboard-exact-task", true);
  const scopeAfter = await ui.control("state.get");
  check("deep-link-kept-execution-workspace", samePath(scopeBefore.workspaceRoot, scopeAfter.workspaceRoot) && scopeBefore.activeDesktopWorkspace?.id === scopeAfter.activeDesktopWorkspace?.id && scopeBefore.permissionProfile === scopeAfter.permissionProfile);
  const draft = `Unsent acceptance draft ${fixture.runId} 保留草稿`;
  await ui.fill(testId("message-input"), draft);
  const input = await ui.element(testId("message-input"));
  await ui.keys(input, "\uE012\uE012");
  const caret = await ui.read("const e=$visible('[data-testid=message-input]');return {start:e.selectionStart,end:e.selectionEnd};");
  await ui.navigate("tasks");
  await wait(() => ui.read(`
    const root=$visible('[data-testid=task-browser]');
    const list=root?.querySelector('[data-testid=task-list]');
    return !!root&&list?.getAttribute('aria-busy')==='false'&&list.querySelectorAll('[data-testid=task-entry]').length===0;
  `), "filtered task browser after conversation back");
  check("browser-preserved-filter-after-deep-link", await ui.read("return $visible('[data-testid=task-search]')?.value===arguments[0].search&&$visible('[data-testid=task-project-filter]')?.dataset.value===arguments[0].project;", filterBefore));
  await ui.navigate("overview");
  await ui.pointer(homeEntry);
  await wait(() => taskSelected(ui, live.id), "draft task reopening");
  check("task-draft-and-caret-survive-route", await ui.read("const e=$visible('[data-testid=message-input]');return e?.value===arguments[0]&&e.selectionStart===arguments[1].start&&e.selectionEnd===arguments[1].end;", draft, caret));
  const detail = await ui.control("tasks.get", { taskId: live.id, messageLimit: 100 });
  check("route-navigation-never-submitted-draft", !detail.messages.some(message => message.content === draft));
  await capture("task-draft-restored.png");
  return {draft,caret,homeEntry,browserScroll};
}
