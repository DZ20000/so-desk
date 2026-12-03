import { testId } from "./ui-acceptance-browser.mjs";
import { verifyReadingControls } from "./ui-acceptance-reading-controls.mjs";

export { verifySidebarDisclosureStability } from "./ui-acceptance-sidebar-navigation.mjs";

export async function verifyNativeReadingAndGrouping(context, { mcp, live, agentId }) {
  const { ui, fixture, wait, check, capture } = context;
  await ui.navigate("overview");
  await wait(() => ui.element(testId("overview-offline-tasks")), "explicit old-task organization entry");
  const grouping = await ui.read(`
    const ids=s=>[...document.querySelectorAll(s+' [data-task-id]')].map(e=>e.dataset.taskId);
    return {current:ids('[data-testid=sidebar-live-tasks]'),
      hasSidebarAttention:!!$visible('[data-testid=sidebar-attention-link]'),
      homeAttentionCount:Number($visible('[data-testid=overview-attention-count]')?.dataset.count??0),
      repeatedAttentionList:!!$visible('[data-testid=sidebar-attention-tasks]'),
      resumable:!!$visible('[data-testid=overview-offline-tasks]')};
  `);
  check("old-running-conversations-remain-reachable-in-recent", grouping.resumable
    && fixture.staleRunningTaskIds.every(id => grouping.current.includes(id))
    && !grouping.repeatedAttentionList && !grouping.hasSidebarAttention);
  const home = testId("overview-live-tasks") + " " + testId("task-entry") + '[data-task-id="' + live.id + '"]';
  await ui.pointer(home);
  await wait(() => ui.element(testId("message-input")), "real conversation for reading verification");
  const code = 'const value = "<tag> & 中文 🙂 café e\u0301";\n  const path = "E:\\\\项目\\\\readme.txt";  \n\tconsole.log(value, path);\nconst longLine = "' + "保持原文 <> & * _ \\\\ / ".repeat(18) + '";';
  const content = ["## Readable native content", "First ordinary line\nSecond ordinary line",
    "- One useful item\n- Another useful item", "Link: https://example.test/reference?q=one",
    "```typescript\n" + code + "\n```"].join("\n\n");
  const reply = await mcp.tool("tasks.message.send", { taskId: live.id, agentId,
    agentName: "Acceptance live Agent", content });
  const message = reply.messages.findLast(item => item.role === "assistant" && item.content === content);
  const selector = '[data-testid=task-message][data-message-id="' + message.id + '"]';
  const reading = await wait(() => ui.read(`
    const row=document.querySelector(arguments[0]),body=row?.querySelector('[data-testid=message-body]');
    const pre=body?.querySelector('.tasks-md-pre pre'),head=body?.querySelector('.tasks-md-code-head');
    const link=body?.querySelector('.tasks-md-link'),p=body?.querySelector('p');
    if(!pre||!head||!link||!p)return null;
    const cs=getComputedStyle(pre),hs=getComputedStyle(body.querySelector('h2')),ps=getComputedStyle(p);
    return {code:pre.textContent,language:head.querySelector('span')?.textContent,
      copyButton:!!head.querySelector('button'),codeTabIndex:pre.tabIndex,fontFamily:cs.fontFamily,
      headingSize:parseFloat(hs.fontSize),bodySize:parseFloat(ps.fontSize),
      breaks:body.querySelectorAll('br').length,items:body.querySelectorAll('li').length,
      link:link.querySelector('.tasks-md-link-label')?.textContent,linkCopy:!!link.querySelector('button'),
      hasActiveLink:!!body.querySelector('a[href]'),images:body.querySelectorAll('img').length};
  `, selector), "actual WebView2 readable Markdown");
  check("native-code-block-readable", reading.code.trimEnd() === code && reading.language === "typescript"
    && reading.copyButton && reading.codeTabIndex === 0 && /mono|consolas|courier/i.test(reading.fontFamily));
  check("native-prose-hierarchy-and-line-breaks", reading.headingSize > reading.bodySize && reading.breaks >= 1 && reading.items === 2);
  check("native-bare-link-readable-and-inert", reading.link === "https://example.test/reference?q=one"
    && reading.linkCopy && !reading.hasActiveLink && reading.images === 0);
  await capture("native-message-reading.png", { reading });
  const controls = await verifyReadingControls(context, { rowSelector: selector, code });
  await ui.navigate("settings");
  const anchor = await ui.read("return $allVisible('[data-testid=sidebar-live-tasks] [data-task-id]').find(e=>e.dataset.taskId===arguments[0])?.dataset.taskId;", live.id);
  check("current-conversation-survives-navigation", anchor === live.id);
  await ui.pointer('[data-testid=sidebar-live-tasks] [data-task-id="' + live.id + '"]');
  await wait(() => ui.read("return $visible('[data-testid=task-conversation]')?.dataset.taskId===arguments[0];", live.id), "stable conversation anchor");
  return { grouping, reading, controls, messageId: message.id };
}
