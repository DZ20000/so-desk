// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { createComponentApi, clearFeatureQueries, renderFeature } from "./component-harness.js";
import { SecuritySettings } from "../../../src/renderer/features/settings/security.js";

afterEach(() => { cleanup(); clearFeatureQueries(); });
describe("Settings actual control interactions", () => {
  it("keeps a permission choice as a draft and applies exactly once to the displayed workspace", async () => {
    const f = createComponentApi(); const id = f.state().activeDesktopWorkspace!.id;
    renderFeature(<SecuritySettings active workspaceId={id} />);
    const apply = screen.getByTestId("permissions-apply") as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: /Work in this folder/ }));
    await waitFor(() => expect(apply.disabled).toBe(false));
    expect(f.api.setPermissionProfile).not.toHaveBeenCalled();
    expect(f.api.chooseWorkspace).not.toHaveBeenCalled();
    fireEvent.click(apply); fireEvent.click(apply);
    await waitFor(() => expect(f.api.setPermissionProfile).toHaveBeenCalledExactlyOnceWith("workspace", id));
    await waitFor(() => expect(apply.disabled).toBe(true));
    expect(f.state().activeDesktopWorkspace?.permissionProfile).toBe("workspace");
    expect(f.api.getManifest).not.toHaveBeenCalled();
  });
  it("disables applying a retained task scope after it becomes inactive and never writes the default folder", async () => {
    const f = createComponentApi(); const id = f.state().activeDesktopWorkspace!.id;
    renderFeature(<SecuritySettings active workspaceId={id} />);
    fireEvent.click(screen.getByRole("radio", { name: /Work in this folder/ }));
    f.change({ activeDesktopWorkspace: null });
    const apply = screen.getByTestId("permissions-apply") as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    fireEvent.click(apply);
    expect(f.api.setPermissionProfile).not.toHaveBeenCalled();
    expect(f.api.chooseWorkspace).not.toHaveBeenCalled();
    expect(screen.getByTestId("permission-scope").getAttribute("data-workspace-id")).toBe(id);
  });
  it("does not publish a late permission result into a replacement workspace", async () => {
    const f = createComponentApi(); const original = f.state(); const id = original.activeDesktopWorkspace!.id;
    let finish!: (value: typeof original) => void;
    f.api.setPermissionProfile.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    renderFeature(<SecuritySettings active workspaceId={id} />);
    fireEvent.click(screen.getByRole("radio", { name: /Work in this folder/ }));
    fireEvent.click(screen.getByTestId("permissions-apply"));
    await waitFor(() => expect(f.api.setPermissionProfile).toHaveBeenCalledOnce());
    f.change({ workspaceRoot: "C:/Projects/other", activeDesktopWorkspace: { ...original.activeDesktopWorkspace!, id: "other-workspace", root: "C:/Projects/other" } });
    await act(async () => { finish({ ...original, activeDesktopWorkspace: { ...original.activeDesktopWorkspace!, permissionProfile: "workspace" } }); });
    expect(screen.queryByText("Workspace permission saved.")).toBeNull();
    expect((screen.getByTestId("permissions-apply") as HTMLButtonElement).disabled).toBe(true);
    expect(f.state().activeDesktopWorkspace?.id).toBe("other-workspace");
    expect(f.api.chooseWorkspace).not.toHaveBeenCalled();
  });

  it("keeps an open project chooser scoped and disables stale or already active targets", async () => {
    const f = createComponentApi(); const id = f.state().activeDesktopWorkspace!.id;
    renderFeature(<SecuritySettings active workspaceId={id} />);
    fireEvent.click(screen.getByRole("button", { name: "Manage project directory" }));
    await screen.findByRole("dialog", { name: "Project directory" });
    await waitFor(() => expect(f.api.readProjectWorkspaces).toHaveBeenCalledOnce());
    expect((screen.getByRole("button", { name: "Switch directory" }) as HTMLButtonElement).disabled).toBe(true);
    f.change({ activeDesktopWorkspace: null });
    const choose = screen.getByRole("button", { name: "Choose folder…" }) as HTMLButtonElement;
    expect(choose.disabled).toBe(true);
    fireEvent.click(choose);
    expect(f.api.chooseWorkspace).not.toHaveBeenCalled();
    expect(f.api.chooseProjectWorkspace).not.toHaveBeenCalled();
    expect(f.api.selectProjectWorkspace).not.toHaveBeenCalled();
  });

});
