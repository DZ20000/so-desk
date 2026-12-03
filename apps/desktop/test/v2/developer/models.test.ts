import { describe, expect, it } from "vitest";
import { canTypeElement, coordinateTarget, parseArtifactPaths, parseDomains, previewTarget, pythonInput, terminalSize } from "../../../src/renderer/features/developer/models.js";
import { changeStructure, editStep, initialWorkflow, makeEntries, parseSteps, parseTemplates, undoWorkflow, workflowInput } from "../../../src/renderer/features/developer/workflow-model.js";
import type { DesktopBrowserElement } from "../../../src/shared.js";

describe("developer action input boundaries", () => {
  it("preserves Python source byte-for-byte and deduplicates only artifact paths", () => {
    const code = 'print("中文")\n\n# keep trailing spaces  \n';
    expect(pythonInput(code, " tools ", "900", "reports/result.json,\nreports/result.json\nlogs/out.txt")).toEqual({
      mode: "code", code, cwd: "tools", timeoutMs: 900000, artifactPaths: ["reports/result.json", "logs/out.txt"],
    });
  });
  it.each(["", "1.5", "120abc", "0", "901", "Infinity"])("rejects an invalid Python timeout %j before dispatch", timeout => {
    expect(() => pythonInput("print(1)", "", timeout, "")).toThrow();
  });
  it.each(["../escape.json", "a/../escape", "/root/out", "\\\\host\\out", "C:\\out.json", "a\\..\\out"])("rejects escaping artifact %s", path => {
    expect(() => parseArtifactPaths(path)).toThrow("artifactPath");
  });
  it("enforces 64 declared output paths and accepts contained non-ASCII paths", () => {
    expect(parseArtifactPaths("输出/report.json")).toEqual(["输出/report.json"]);
    expect(() => parseArtifactPaths(Array.from({ length: 65 }, (_, i) => "out/" + i).join(","))).toThrow("artifactLimit");
  });
  it("uses the actual terminal size bounds without parseInt truncation", () => {
    expect(terminalSize("500", "200")).toEqual({ columns: 500, rows: 200 });
    for (const columns of ["20px", "501", "19", "1.2", ""]) expect(() => terminalSize(columns, "32")).toThrow();
  });
  it("normalizes the allowlist without accepting URL-shaped domains", () => {
    expect(parseDomains("EXAMPLE.COM, example.com,\nlocalhost")).toEqual(["example.com", "localhost"]);
    for (const domain of ["https://example.com", "example.com:443", "*.example.com", "example.com/path", ".example.com", "999.2.3.4", ""]) {
      expect(() => parseDomains(domain)).toThrow();
    }
  });
  it("blocks disabled, noneditable and protected browser fields", () => {
    const field: DesktopBrowserElement = { ref: "e7", tag: "input", role: "textbox", name: "Message", text: "", type: "text",
      disabled: false, editable: true, sensitive: false, bounds: { x: 0, y: 0, width: 100, height: 32 } };
    expect(canTypeElement(field)).toBe(true);
    expect(canTypeElement({ ...field, sensitive: true })).toBe(false);
    expect(canTypeElement({ ...field, disabled: true })).toBe(false);
    expect(canTypeElement({ ...field, editable: false })).toBe(false);
    expect(canTypeElement(undefined)).toBe(false);
  });
});

describe("desktop target selection", () => {
  const screen = { x: -1920, y: -200, width: 3840, height: 1280 };
  it("uses the actual virtual desktop origin and bounds", () => {
    expect(previewTarget(screen, 0, 0)).toEqual({ x: -1920, y: -200, relativeX: 0, relativeY: 0 });
    const edge = previewTarget(screen, 1, 1);
    expect(edge.x).toBe(1919); expect(edge.y).toBe(1079);
    expect(coordinateTarget(screen, 0, 0)).toEqual({ x: 0, y: 0, relativeX: 0.5, relativeY: 200 / 1280 });
  });
  it("rejects outside and fractional coordinates instead of silently clicking elsewhere", () => {
    for (const [x, y] of [[1920, 0], [-1921, 0], [0, 1080], [0.5, 0], [NaN, 0]]) {
      expect(() => coordinateTarget(screen, x!, y!)).toThrow("coordinateInvalid");
    }
  });
});

describe("workflow draft and execution contract", () => {
  it("validates mixed sequential steps without rewriting command or Python content", () => {
    const steps = [{ kind: "validation", task: "typecheck" }, { kind: "terminal", command: " Write-Output 'hello' " }, { kind: "python", code: "print(1)\n" }];
    expect(parseSteps(JSON.stringify(steps))).toEqual(steps);
    const draft = { ...initialWorkflow(), label: "Review", json: JSON.stringify(steps) };
    expect(workflowInput(draft, "", "3600")).toEqual({ label: "Review", cwd: "", steps, timeoutMs: 3600000 });
  });
  it.each(["{", "[]", '[{"kind":"validation","task":"deploy"}]', '[{"kind":"terminal","command":""}]',
    '[{"kind":"python","code":" "}]', '[{"kind":"unknown"}]'])("retains rejection of invalid step data %s", source => {
    expect(() => parseSteps(source)).toThrow();
  });
  it("rejects more than 20 steps and invalid templates, without executing a template", () => {
    expect(() => parseSteps(JSON.stringify(Array.from({ length: 21 }, () => ({ kind: "validation", task: "test" }))))).toThrow("workflowCount");
    expect(parseTemplates([{ id: "good", label: "Checks", steps: [{ kind: "validation", task: "test" }] }, { id: "bad", label: "Bad", steps: [] }, null])).toHaveLength(1);
  });
  it("Undo restores both an invalid JSON draft and its prior label after a template change", () => {
    const initial = { ...initialWorkflow(), label: "Unsaved draft", json: '[{"kind":' };
    const replacement = makeEntries([{ kind: "validation", task: "build" }]);
    const changed = changeStructure(initial, replacement, replacement[0]!.id, "Build");
    expect(changed.label).toBe("Build");
    const restored = undoWorkflow(changed);
    expect(restored.label).toBe(initial.label); expect(restored.json).toBe(initial.json);
    expect(restored.entries).toEqual(initial.entries); expect(restored.undo).toBeNull();
  });
  it("keeps stable step identities while editing and does not resurrect an obsolete undo", () => {
    const initial = initialWorkflow();
    const edited = editStep(initial, initial.entries[0]!.id, { kind: "terminal", command: "pnpm test" });
    expect(edited.entries[0]!.id).toBe(initial.entries[0]!.id);
    expect(edited.entries[1]).toBe(initial.entries[1]);
    expect(edited.undo).toBeNull(); expect(parseSteps(edited.json)[0]).toEqual({ kind: "terminal", command: "pnpm test" });
  });
});
