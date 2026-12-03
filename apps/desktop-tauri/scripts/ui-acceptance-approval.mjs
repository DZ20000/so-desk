import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { containedPath, readFixture } from "./ui-acceptance-fixture.mjs";
import { connectMcp } from "./ui-acceptance-protocol.mjs";
import { browser, requireValue, samePath, waitFor } from "./ui-acceptance-browser.mjs";

/** Terminal fixture: observe the trusted window and actual main-window navigation,
 * then stop only this run's Gateway. No approval decision is submitted.
 * A transport timeout is not evidence of cancellation. */
export async function inspectOwnedPendingApproval({ driver, directory, selectors, signal, capture, observeMainPending }) {
  requireValue(typeof observeMainPending === "function", "Approval inspection requires the real main-window pending navigation.");
  for (const key of ["dialog", "requester", "target", "defaultFocus"]) requireValue(typeof selectors?.[key] === "string" && selectors[key].trim() !== "", "Approval inspection requires the reviewed V2 DOM selectors.");
  const fixture = await readFixture(directory);
  const ui = browser(driver, signal), cleanupUi = browser(driver);
  const state = await ui.control("state.get");
  requireValue(state?.phase === "running" && samePath(state.workspaceRoot, fixture.workspaceDirectory), "Approval inspection requires this run's isolated workspace.");
  requireValue((await ui.control("approvals.list")).length === 0, "Approval inspection requires an empty isolated approval queue.");
  const mainHandle = await driver.command("/window");
  const originalHandles = new Set(await driver.command("/window/handles"));
  requireValue(typeof mainHandle === "string" && originalHandles.has(mainHandle), "Approval inspection requires the attached main WebView.");
  const relativePath = `acceptance-never-created-${fixture.runId}.txt`;
  const target = containedPath(fixture.workspaceDirectory, join(fixture.workspaceDirectory, relativePath));
  const assertAbsent = async () => {
    try { await lstat(target); }
    catch (error) { if (error?.code === "ENOENT") return; }
    throw new Error("Approval fixture path must not exist.");
  };
  await assertAbsent();
  let mcp = null, pendingOutcome = null, pendingSettled = false, approvalHandle = null;
  let observation = null, outcome = null, cleanup = null, approvalExpiresAt = null, mainPendingNavigation = null;
  try {
    const elevated = await ui.control("permission.set", { profile: "consequential" });
    requireValue(elevated?.permissionProfile === "consequential" && samePath(elevated.workspaceRoot, fixture.workspaceDirectory), "Approval fixture permission must remain in the isolated workspace.");
    mcp = await connectMcp(await ui.control("connection.bundle"), signal);
    // Missing, run-specific target plus a guarded digest: no real file can be
    // changed, even if an unintended grant occurs. No shell or native test API.
    pendingOutcome = mcp.tool("files.delete", { path: relativePath, expectedSha256: "0".repeat(64) }).then(
      () => { pendingSettled = true; return "unexpected-success"; },
      error => { pendingSettled = true; return error?.code === "ACCEPTANCE_MCP_TOOL_REJECTED" ? "tool-rejected" : "transport-failed"; },
    );
    const request = await waitFor(async () => {
      requireValue(!pendingSettled, "Approval fixture request settled before inspection.");
      const entries = await ui.control("approvals.list");
      requireValue(entries.length <= 1, "Unexpected approval appeared in the isolated runtime.");
      const entry = entries[0];
      return entry?.phase === "active" && entry.toolName === "files.delete" && entry.context?.target?.kind === "path" && entry.context.target.value === relativePath ? entry : null;
    }, "owned formal MCP approval", 5_000, signal);
    approvalExpiresAt = Date.parse(request.expiresAt);
    requireValue(request.context?.permissionLevel === "consequential" && request.context?.destructive === true && typeof request.context?.requesterId === "string", "Approval fixture omitted its authoritative context.");
    await waitFor(async () => await ui.control("approvals.open", { requestId: request.id }) === "opened", "owned approval window opening", 2_500, signal);
    approvalHandle = await waitFor(async () => {
      const created = (await driver.command("/window/handles")).filter(handle => !originalHandles.has(handle));
      requireValue(created.length <= 1, "Approval inspection found unexpected native WebViews.");
      return created[0] ?? null;
    }, "owned approval WebView handle", 2_500, signal);
    await driver.command("/window", "POST", { handle: approvalHandle });
    const url = new URL(await driver.command("/url"));
    requireValue(url.pathname === "/approval.html" && !url.search && !url.hash && !url.port && !url.username && !url.password && ((["http:", "https:"].includes(url.protocol) && url.hostname === "tauri.localhost") || (url.protocol === "tauri:" && url.hostname === "localhost")), "Approval inspection refused an unexpected WebView URL.");
    const current = await driver.command("/execute/async", "POST", {
      script: "const done=arguments[arguments.length-1];window.__TAURI_INTERNALS__.invoke('approval_current').then(value=>done({ok:true,value}),()=>done({ok:false}));", args: [],
    });
    requireValue(current?.ok === true && current.value?.id === request.id && current.value?.toolName === "files.delete", "Approval WebView is not bound to the fixture request.");
    const visible = await waitFor(() => ui.read(`
      const s=arguments[0],dialog=document.querySelector(s.dialog),focus=document.querySelector(s.defaultFocus);
      const r=dialog?.getBoundingClientRect();
      return r?.width>0&&r.height>0&&focus===document.activeElement&&!focus.disabled
        ? {requester:document.querySelector(s.requester)?.textContent??'',target:document.querySelector(s.target)?.textContent??'',requestId:dialog.dataset.requestId,phase:dialog.dataset.phase,risk:dialog.dataset.risk,defaultFocus:true}:null;`, selectors), "approval content and default keyboard focus", 2_500, signal);
    requireValue(visible.requestId===request.id&&visible.phase==="pending"&&visible.risk==="destructive"&&visible.requester.includes(request.context.requesterId) && visible.target.includes(relativePath), "Approval window omitted its fixture identity, requester, target or risk.");
    requireValue(!pendingSettled && Date.parse(request.expiresAt) > Date.now() + 1_000, "Approval inspection expired or settled before runtime cancellation.");
    await assertAbsent();
    await ui.hover(selectors.dialog);
    const decisionAppearance=await ui.read(
      "const allow=$visible('#approval-allow'),deny=$visible('#approval-deny'),risk=$visible('#approval-status'),message=$visible('#approval-message');if(!allow||!deny)return null;const a=getComputedStyle(allow),d=getComputedStyle(deny);return {allow:{primary:allow.classList.contains('approval-button-primary'),secondary:allow.classList.contains('approval-button-secondary'),background:a.backgroundColor,color:a.color,border:a.borderColor},deny:{background:d.backgroundColor,color:d.color,border:d.borderColor},riskText:risk?.textContent??'',riskVisible:!!risk,messageVisible:!!message,defaultFocus:document.activeElement===deny};");
    requireValue(decisionAppearance?.allow.secondary&&!decisionAppearance.allow.primary&&decisionAppearance.defaultFocus&&
      decisionAppearance.allow.background===decisionAppearance.deny.background&&
      decisionAppearance.allow.color===decisionAppearance.deny.color&&decisionAppearance.allow.border===decisionAppearance.deny.border&&
      decisionAppearance.allow.color!==decisionAppearance.allow.background&&decisionAppearance.riskVisible&&
      decisionAppearance.riskText.trim().length>0&&decisionAppearance.messageVisible,
      "The destructive approval must retain visible risk text and equal secondary decision styling with Deny focus.");
    observation = { requestId: request.id, toolName: request.toolName, target: relativePath, defaultFocusObserved: true, decisionSubmitted: false, decisionAppearance };
    if(typeof capture==="function")await capture("approval-pending-observation.png",{requestId:request.id,risk:visible.risk,decisionSubmitted:false});
    // Preserve the original Deny-focus observation before touching the main window.
    await driver.command("/window", "POST", { handle: mainHandle });
    mainPendingNavigation = await observeMainPending({ ui, requestId: request.id });
    requireValue(mainPendingNavigation?.requestId === request.id && mainPendingNavigation.previousTab === "audit" && mainPendingNavigation.destinationTab === "approvals" &&
      mainPendingNavigation.overviewRequestVisible === true && mainPendingNavigation.pendingRequestVisible === true && mainPendingNavigation.decisionSubmitted === false,
      "Main-window navigation did not verify this pending approval.");
    const remaining = await ui.control("approvals.list");
    requireValue(Array.isArray(remaining) && remaining.length === 1 && remaining[0].id === request.id && remaining[0].phase === "active" &&
      remaining[0].toolName === request.toolName && remaining[0].context?.target?.kind === "path" && remaining[0].context.target.value === relativePath,
      "Main-window navigation changed the owned pending approval queue.");
    requireValue(!pendingSettled && approvalExpiresAt > Date.now() + 1_000, "Approval settled or expired during main-window navigation.");
  } finally {
    // Deliberately independent of an aborted scenario signal: stop only this
    // verified runtime and observe broker/surface cleanup before returning.
    try {
      await driver.command("/window", "POST", { handle: mainHandle });
      const stopped = await cleanupUi.control("runtime.stop");
      requireValue(stopped?.phase === "stopped" && samePath(stopped.workspaceRoot, fixture.workspaceDirectory), "Approval fixture runtime did not stop.");
      requireValue((await cleanupUi.control("approvals.list")).length === 0, "Approval fixture queue did not clear after runtime stop.");
      await waitFor(async () => {
        const handles = await driver.command("/window/handles");
        return handles.every(handle => originalHandles.has(handle));
      }, "approval window removal after runtime stop", 5_000);
      outcome = await pendingOutcome;
      await assertAbsent();
      cleanup = { method: "runtime.stop", runtimeStopped: true, pendingApprovals: 0, approvalWindowRemoved: true, completedBeforeApprovalExpiry: approvalExpiresAt !== null && Date.now() < approvalExpiresAt };
    } finally { await mcp?.close(); }
  }
  requireValue(observation !== null && outcome === "tool-rejected", "Approval inspection requires an observed tool rejection; a transport timeout is not cancellation evidence.");
  requireValue(cleanup.completedBeforeApprovalExpiry, "Approval expired before runtime cleanup completed; expiry is not cancellation evidence.");
  return { observation, mainPendingNavigation, cleanup, mcpOutcome: outcome, execution: "not-granted", complete: true };
}
