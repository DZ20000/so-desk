import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { permissionScope, samePermissionScope } from "../../apps/desktop/src/renderer/features/settings/model.js";
import type { DesktopRuntimeState } from "../../apps/desktop/src/shared.js";
const root = resolve(process.cwd(), "apps/desktop/src/renderer");
const source = (name: string) => readFileSync(resolve(root, name), "utf8");
function files(directory: string): string[] {
  return readdirSync(resolve(root, directory), { withFileTypes: true }).flatMap(entry => {
    const path = directory + "/" + entry.name;
    return entry.isDirectory() ? files(path) : /\.tsx?$/u.test(path) ? [path] : [];
  });
}
function jsxElements(name: string, tag: string): readonly ts.JsxOpeningElement[] {
  const file = ts.createSourceFile(name, source(name), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const result: ts.JsxOpeningElement[] = [];
  const visit = (node: ts.Node): void => { if (ts.isJsxOpeningElement(node) && node.tagName.getText(file) === tag) result.push(node); ts.forEachChild(node, visit); };
  visit(file); return result;
}
function attribute(node: ts.JsxOpeningElement, name: string): string {
  const property = node.attributes.properties.find(value => ts.isJsxAttribute(value) && value.name.getText() === name);
  return property?.getText() ?? "";
}
function functionBody(name: string): string {
  const text = source("features/settings/actions.ts");
  const file = ts.createSourceFile("actions.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found = file.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name) as ts.FunctionDeclaration | undefined;
  expect(found?.body, name).toBeDefined(); return found!.body!.getText(file);
}

describe("V2 workspace permission UI boundaries", () => {
  it("has one four-level selector with a local draft and one explicit Apply action in Settings", () => {
    const settings = source("features/settings/security.tsx");
    const groups = jsxElements("features/settings/security.tsx", "RadioGroup");
    expect(groups).toHaveLength(1);
    expect(settings).toMatch(/\[\s*"observe",\s*"workspace",\s*"consequential",\s*"bypass"\s*\]\s+as const/u);
    const change = attribute(groups[0]!, "onChange");
    expect(change).toContain("setDraft");
    expect(change).not.toMatch(/applyPermission|setPermissionProfile|\.run\(/u);
    expect(attribute(groups[0]!, "isDisabled")).toContain("scope === null");
    const apply = jsxElements("features/settings/security.tsx", "Button").filter(node => attribute(node, "data-testid").includes("permissions-apply"));
    expect(apply).toHaveLength(1);
    expect(attribute(apply[0]!, "onPress")).toContain("apply(selected)");
    expect(attribute(apply[0]!, "isDisabled")).toContain("scope === null");
    const writers = ["app", "features", "state"].flatMap(files).filter(name => /\bsetPermissionProfile\s*\(/u.test(source(name)));
    expect(writers).toEqual(["features/settings/actions.ts"]);
    expect(source("features/settings/index.tsx")).toContain("<SecuritySettings");
    expect(source("features/settings/index.tsx")).toContain("workspaceId={route.workspaceId}");
  });

  it("retains an explicit workspace identity, refusing an inactive ID or same-ID directory replacement", () => {
    // Only the permission projection is needed by these pure scope functions.
    const projection: Pick<DesktopRuntimeState, "workspaceRoot" | "permissionProfile" | "rememberedPermissionProfile" | "unattendedWorkspaceAccess" | "activeDesktopWorkspace"> = {
      workspaceRoot: "C:/Projects/default", permissionProfile: "observe", rememberedPermissionProfile: "observe", unattendedWorkspaceAccess: false,
      activeDesktopWorkspace: { id: "project-workspace", projectId: "project", root: "C:/Projects/scoped",
        permissionProfile: "workspace", rememberedPermissionProfile: "workspace", unattendedWorkspaceAccess: true },
    };
    const state = projection as DesktopRuntimeState;
    const expected = permissionScope(state, "project-workspace");
    expect(expected).toMatchObject({ workspaceId: "project-workspace", root: "C:/Projects/scoped", profile: "workspace" });
    expect(permissionScope(state, "inactive-workspace")).toBeNull();
    expect(permissionScope({ ...state, activeDesktopWorkspace: null }, "project-workspace")).toBeNull();
    const replaced = { ...state, activeDesktopWorkspace: { ...projection.activeDesktopWorkspace!, root: "C:/Projects/replaced" } };
    expect(samePermissionScope(permissionScope(replaced, "project-workspace"), expected)).toBe(false);
    expect(permissionScope(state, null)?.root).toBe("C:/Projects/default");
    const revalidate = functionBody("requirePermissionScope");
    expect(revalidate).toContain("await api.getState()");
    expect(revalidate).toContain("samePermissionScope");
    expect(revalidate).toContain("throw new InactiveWorkspaceError()");
    const apply = functionBody("applyPermission");
    expect(apply.indexOf("await requirePermissionScope")).toBeLessThan(apply.indexOf("api.setPermissionProfile"));
    expect(apply).toContain("scope.workspaceId ?? undefined");
    expect(apply).not.toContain('"desktop-workspace"');
  });

  it("keeps unattended restoration separate from permission elevation", () => {
    for (const name of ["applyWorkspaceRestore", "enableUnattendedHost"]) {
      const body = functionBody(name);
      expect(body).toContain("requirePermissionScope");
      expect(body).not.toContain("setPermissionProfile");
    }
    expect(functionBody("applyWorkspaceRestore")).toContain("api.setUnattendedWorkspaceAccess(enabled, scope.workspaceId ?? undefined)");
    expect(source("features/settings/host.tsx")).toContain("applyWorkspaceRestore(desktopApi(), scope, enabled)");
    expect(source("features/settings/messages.ts")).toContain("The current permission stays selected.");
    for (const name of ["README.md", "docs/architecture.md", "docs/remote-host.md"]) {
      const text = readFileSync(resolve(process.cwd(), name), "utf8");
      expect(text).not.toContain("Enabling unattended access from L1 raises");
      expect(text).not.toContain("Choosing L1 revokes unattended access");
    }
    // Real Settings control tests separately cover choosing without writing, exact-ID Apply,
    // native cancellation and a late response after this workspace disappears.
  });
});
