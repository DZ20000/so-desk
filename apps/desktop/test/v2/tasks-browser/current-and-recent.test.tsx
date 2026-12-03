// @vitest-environment jsdom
import { clearFeatureQueries, renderFeature } from "../settings/component-harness.js";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Sidebar } from "../../../src/renderer/app/shell/Sidebar.js";
import { SidebarTaskRow } from "../../../src/renderer/app/shell/SidebarTaskRow.js";
import { readSidebarPreferences, setTaskPinned } from "../../../src/renderer/app/shell/sidebar-preferences.js";
import { OverviewPage } from "../../../src/renderer/features/overview/index.js";
import { TaskBrowser } from "../../../src/renderer/features/tasks/TaskBrowser.js";
import { taskWorkspaceQueryKey } from "../../../src/renderer/features/tasks/queries.js";
import { readCollapsedTasks, setTaskCollapsed } from "../../../src/renderer/features/tasks/task-visibility.js";
import { clearFeatureState } from "../../../src/renderer/state/feature-state.js";
import { queryClient } from "../../../src/renderer/state/query.js";
import { intents, readRoute } from "../../../src/renderer/state/router.js";
import { setupOverview, snapshot, task, workingTask } from "../overview/fixtures.js";

afterEach(() => {
  cleanup(); clearFeatureQueries();
  for (const id of readSidebarPreferences().pinnedTaskIds) setTaskPinned(id, false);
  for (const id of Object.keys(readCollapsedTasks())) setTaskCollapsed(id, false);
  for (const key of ["tasks:browser:filters", "tasks:browser:advanced", "tasks:browser:organizing", "tasks:browser:scroll", "tasks:browser:last-opened", "shell:project-group-open", "shell:expanded-projects"]) clearFeatureState(key);
});
describe("Current and recent task surfaces", () => {
  const agentAt=(at:string|null)=>({id:"agent-test",name:"Agent",presence:"online" as const,lastHeartbeatAt:at});
  it("updates Recent, project children and their clocks from Agent activity alone without promoting a user send or changing pins", async () => {
    const t1="2026-11-28T10:00:00Z", t2="2026-11-28T11:00:00Z", t3="2026-11-28T12:00:00Z";
    const report=(id:string,createdAt:string)=>({messageId:id+"-reply",sequence:1,agentId:"agent-test",agentName:"Agent",createdAt,contentPreview:"Reply"});
    let a=task("A",{latestReport:report("A",t1),updatedAt:t1,lastActivityAt:t1,agent:agentAt(t1)});
    const b=task("B",{latestReport:report("B",t2),updatedAt:t2,lastActivityAt:t2,agent:agentAt(t2)}), pinned=task("pinned",{latestReport:report("pinned",t3),agent:agentAt(t1)});
    const secondPin=task("pin-older",{latestReport:report("pin-older",t1),agent:agentAt(t1)}), tasks=()=>[a,b,pinned,secondPin];
    const fixture=setupOverview(tasks()); setTaskPinned(pinned.id,true); setTaskPinned(secondPin.id,true);
    // Retain revision and all project metadata: a pure session observation still updates the list.
    const publish=()=>queryClient.setQueryData(taskWorkspaceQueryKey(),{...fixture.snapshot,projects:fixture.snapshot.projects.map(project=>({...project,tasks:tasks()}))});
    renderFeature(<Sidebar route={{id:"tasks",view:"tasks",taskId:a.id}} rail={false}/>);
    const ids=()=>within(screen.getByTestId("sidebar-recent")).getAllByTestId("task-entry").map(row=>row.dataset.taskId);
    const projects=screen.getByTestId("sidebar-projects");
    fireEvent.click(projects.querySelector("h2 button")!); fireEvent.click(screen.getByTestId("sidebar-project"));
    const projectIds=()=>within(projects).getAllByTestId("task-entry").map(row=>row.dataset.taskId).filter(id=>id==="A"||id==="B");
    expect(ids()).toEqual(["B","A"]);
    expect(projectIds()).toEqual(["B","A"]);
    a={...a,updatedAt:t3,lastActivityAt:t3,lastActivityLabel:"User message saved"};
    await act(async()=>{publish();await new Promise(done=>setTimeout(done,0));});
    expect(ids()).toEqual(["B","A"]);
    expect(projectIds()).toEqual(["B","A"]);
    expect(within(screen.getByTestId("sidebar-recent")).getAllByTestId("task-entry").find(row=>row.dataset.taskId==="A")?.getAttribute("aria-current")).toBe("page");
    a={...a,agent:agentAt(t3)};
    act(publish);
    await waitFor(()=>expect(ids()).toEqual(["A","B"]));
    expect(projectIds()).toEqual(["A","B"]);
    expect(screen.getAllByTestId("task-entry").filter(row=>row.dataset.taskId==="A").map(row=>row.querySelector("time")?.dateTime)).toEqual([t3,t3]);
    expect(within(screen.getByTestId("sidebar-pinned")).getAllByTestId("task-entry").find(row=>row.dataset.taskId==="pinned")?.querySelector("time")?.dateTime).toBe(t3);
    expect(within(screen.getByTestId("sidebar-pinned")).getAllByTestId("task-entry").map(row=>row.dataset.taskId)).toEqual(["pin-older","pinned"]);
  });
  it("puts missing inbound reports last and uses stable IDs for equal report times", async () => {
    const at="2020-01-01T00:00:00Z", latestReport={messageId:"reply",sequence:1,agentId:"agent",agentName:"Agent",createdAt:at,contentPreview:"Old inbound"};
    let tasks=[task("same-z",{latestReport,agent:agentAt(null)}),task("none-z",{latestReport:null,agent:agentAt(null)}),task("same-a",{latestReport,agent:agentAt(null)}),task("legacy-a",{agent:agentAt(null)})];
    setupOverview(tasks); renderFeature(<Sidebar route={{id:"overview"}} rail={false}/>);
    const ids=()=>within(screen.getByTestId("sidebar-recent")).getAllByTestId("task-entry").map(row=>row.dataset.taskId);
    expect(ids()).toEqual(["same-a","same-z","legacy-a","none-z"]);
    tasks=tasks.reverse().map((entry,index)=>({...entry,updatedAt:new Date(2026,0,1,0,index).toISOString(),lastActivityAt:new Date(2026,0,1,0,index).toISOString()}));
    await act(async()=>{queryClient.setQueryData(taskWorkspaceQueryKey(),snapshot(tasks));await new Promise(done=>setTimeout(done,0));});
    expect(ids()).toEqual(["same-a","same-z","legacy-a","none-z"]);
  });
  it("sorts all pages including verified Agent activity with no messages after the first page", async () => {
    const report=(id:string,createdAt:string)=>({messageId:id+"-reply",sequence:1,agentId:"agent",agentName:"Agent",createdAt,contentPreview:"Reply"});
    const tasks=[task("A",{latestReport:report("A","2020-01-01T00:00:00Z"),agent:agentAt(null)}),
      ...Array.from({length:64},(_,index)=>task("no-inbound-"+index,{agent:agentAt(null)})),task("B",{latestReport:null,messageCount:0,agent:agentAt("2020-01-02T00:00:00Z")})];
    const f=setupOverview([],[],false), whole=snapshot(tasks);
    const getPage=async(offset=0)=>({...whole,offset,limit:64,nextOffset:offset+64<tasks.length?offset+64:null,
      projects:whole.projects.map(project=>({...project,tasks:tasks.slice(offset,offset+64)}))});
    Object.assign(f.api,{getTaskWorkspace:getPage});
    renderFeature(<Sidebar route={{id:"overview"}} rail={false}/>);
    await waitFor(()=>expect(within(screen.getByTestId("sidebar-recent")).getAllByTestId("task-entry")).toHaveLength(66));
    expect(within(screen.getByTestId("sidebar-recent")).getAllByTestId("task-entry").slice(0,2).map(row=>row.dataset.taskId)).toEqual(["B","A"]);
    expect(within(screen.getByTestId("sidebar-recent")).getAllByTestId("task-entry")[0]?.querySelector("time")?.dateTime).toBe("2020-01-02T00:00:00Z");
    expect(f.api.getTaskDetail).not.toHaveBeenCalled();
  });
  it("uses the latest bound Agent activity or report while ignoring generic task/operator timestamps", () => {
    const first="2020-01-01T10:00:00Z", userSent="2026-11-29T10:00:00Z", received="2026-11-29T10:01:00Z";
    const report={messageId:"inbound-1",sequence:1,agentId:"agent-test",agentName:"Agent",createdAt:first,contentPreview:"First reply"};
    let current=task("inbound-clock",{latestReport:report,updatedAt:first,lastActivityAt:first,messageCount:10_000,agent:agentAt(first)});
    const f=setupOverview([current]);
    const row=()=> <SidebarTaskRow entry={{task:current,projectId:"project",projectName:"Project",projectRoot:"C:/Project"}}
      currentId={undefined} pinned={false} onOpen={()=>{}} onPin={()=>{}}/>;
    const view=renderFeature(row()), timestamp=()=>screen.getByTestId("task-entry").querySelector("time")?.getAttribute("datetime");
    expect(timestamp()).toBe(first);
    current={...current,updatedAt:userSent,lastActivityAt:userSent,lastActivityLabel:"User message saved",messageCount:10_001};
    view.rerender(row()); expect(timestamp()).toBe(first);
    current={...current,agent:agentAt(userSent)};
    view.rerender(row()); expect(timestamp()).toBe(userSent);
    current={...current,latestReport:{...report,messageId:"inbound-2",sequence:10_002,createdAt:received},updatedAt:received};
    view.rerender(row()); expect(timestamp()).toBe(received);
    expect(f.api.getTaskDetail).not.toHaveBeenCalled(); expect(f.api.invokeTool).not.toHaveBeenCalled();
  });
  it.each(["none", "legacy"])("leaves the sidebar timestamp blank for %s inbound report data", kind => {
    const current=task("no-inbound",{...(kind==="none"?{latestReport:null}:{}),agent:agentAt(null)});
    setupOverview([current]);
    renderFeature(<SidebarTaskRow entry={{task:current,projectId:"project",projectName:"Project",projectRoot:"C:/Project"}}
      currentId={undefined} pinned={false} onOpen={()=>{}} onPin={()=>{}}/>);
    expect(screen.getByTestId("task-entry").querySelector("time")).toBeNull();
  });
  it("keeps formal conversations in Sidebar while Home counts current work and preserves the selected task", async () => {
    const tasks = Array.from({ length: 6 }, (_, index) => workingTask("current-" + index, { title: "Current " + index }));
    const attention = [task("needs-reply", { status: "waiting-user" }), task("older-reply", { status: "waiting-user",
      updatedAt: "2020-01-01T00:00:00Z", lastActivityAt: "2020-01-01T00:00:00Z" })];
    const f = setupOverview([...tasks, ...attention]);
    intents.openTask(tasks[0]!.id);
    setTaskCollapsed(tasks[5]!.id, true);
    renderFeature(<><Sidebar route={{ id: "tasks", view: "tasks", taskId: tasks[0]!.id }} rail={false}/><OverviewPage active/></>);
    expect(screen.getByTestId("sidebar-current-count").dataset.count).toBe("8");
    expect(screen.getByTestId("overview-current-count").dataset.count).toBe("6");
    expect(within(screen.getByTestId("sidebar-live-tasks")).getAllByTestId("task-entry")).toHaveLength(8);
    expect(within(screen.getByTestId("overview-live-tasks")).getAllByTestId("task-entry")).toHaveLength(5);
    expect(screen.queryByTestId("sidebar-current-conversation")).toBeNull();
    expect(screen.queryByTestId("sidebar-attention-link")).toBeNull();
    expect(screen.getByTestId("overview-attention-count").dataset.count).toBe("1");
    expect(screen.getByTestId("overview-backlog").textContent).toContain("1 older unfinished task,");
    act(() => queryClient.setQueryData(taskWorkspaceQueryKey(), snapshot([...tasks.map((entry, index) => index === 0 ? { ...entry, status: "succeeded" as const } : entry), ...attention])));
    await waitFor(() => expect(screen.getByTestId("overview-current-count").dataset.count).toBe("5"));
    expect(screen.getByTestId("sidebar-current-count").dataset.count).toBe("8");
    const conversationRows = within(screen.getByTestId("sidebar-live-tasks")).getAllByTestId("task-entry");
    expect(conversationRows).toHaveLength(8);
    expect(conversationRows.find(row => row.dataset.taskId === tasks[0]!.id)?.dataset.recordedStatus).toBe("succeeded");
    expect(conversationRows.some(row => row.dataset.taskId === tasks[5]!.id)).toBe(true);
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: tasks[0]!.id });
    expect(f.api.claimTask).not.toHaveBeenCalled();
    expect(f.api.selectProjectWorkspace).not.toHaveBeenCalled();
    expect(f.api.invokeTool).not.toHaveBeenCalled();
  });
  it("shows the latest report's actual author independently from the current owner", () => {
    const createdAt = new Date(Date.now() - 60_000).toISOString();
    const f = setupOverview([workingTask("report-identity", { latestReport: { messageId: "report-exact", sequence: 500,
      agentId: "prior-agent", agentName: "Agent Before", createdAt, contentPreview: "Verified the requested layout." },
      agent: { id: "new-agent", name: "Agent Now", presence: "online", lastHeartbeatAt: new Date().toISOString() } })]);
    renderFeature(<OverviewPage active/>);
    const row = screen.getByTestId("task-entry");
    expect(row.textContent).toContain("Verified the requested layout.");
    expect(row.textContent).toContain("Agent Before");
    // The current owner remains in the context line, independently of the report author.
    expect(row.closest(".tasks-row-card")?.querySelector(".tasks-row-owner")?.textContent).toBe("Agent Now");
    expect(row.querySelector('[data-message-id="report-exact"]')).toBeTruthy();
    fireEvent.click(row);
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: "report-identity" });
    expect(f.api.selectProjectWorkspace).not.toHaveBeenCalled();
  });
  it("finds old tasks through All and restores a collapsed record directly without writing to the host", () => {
    const oldAt = new Date(Date.now() - 8 * 86_400_000).toISOString();
    const old = task("old-exact", { title: "Older record", updatedAt: oldAt, lastActivityAt: oldAt,
      agent: { id: "old-agent", name: "Old Agent", presence: "offline", lastHeartbeatAt: null } });
    const original = JSON.stringify(old);
    const f = setupOverview([task("recent-exact", { title: "Recent record" }), old]);
    setTaskCollapsed(old.id, true);
    renderFeature(<TaskBrowser active mode="full"/>);
    expect(screen.getAllByTestId("task-entry").map(row => row.dataset.taskId)).toEqual(["recent-exact"]);
    fireEvent.click(screen.getByTestId("task-range-all"));
    expect(screen.getAllByTestId("task-entry")).toHaveLength(2);
    fireEvent.click(screen.getByTestId("task-range-collapsed"));
    expect(screen.getByTestId("task-entry").dataset.taskId).toBe(old.id);
    fireEvent.click(screen.getByTestId("task-organize-toggle"));
    expect(readCollapsedTasks()[old.id]).toBeUndefined();
    fireEvent.click(screen.getByTestId("task-range-all"));
    const restored = screen.getAllByTestId("task-entry").find(row => row.dataset.taskId === old.id)!;
    expect(restored.dataset.recordedStatus).toBe("running");
    const footer = screen.getByTestId("task-browser-footer");
    expect(footer.closest('[data-region="task-list"]')).toBeTruthy();
    expect(footer.compareDocumentPosition(restored) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    fireEvent.click(restored);
    expect(readRoute()).toEqual({ id: "tasks", view: "tasks", taskId: old.id });
    expect(JSON.stringify(old)).toBe(original);
    for (const operation of [f.api.claimTask, f.api.sendTaskUserMessage, f.api.chooseWorkspace, f.api.selectProjectWorkspace, f.api.invokeTool]) expect(operation).not.toHaveBeenCalled();
  });
});
