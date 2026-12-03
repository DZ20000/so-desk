// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import { CodeEditor } from "../../../src/renderer/features/developer/code-editor.js";

afterEach(() => { cleanup(); document.querySelector('meta[property="csp-nonce"]')?.remove(); });
function editor(): EditorView {
  const value = EditorView.findFromDOM(screen.getByRole("textbox", { name: "Python source" }));
  if (!value) throw new Error("The real CodeMirror view was not mounted");
  return value;
}

describe("developer CodeMirror lifecycle", () => {
  it("uses the current document nonce for its generated styles", () => {
    const nonce = "document-specific-nonce";
    const meta = document.createElement("meta");
    meta.setAttribute("property", "csp-nonce"); meta.nonce = nonce; document.head.append(meta);
    render(<CodeEditor identity={"nonce-" + crypto.randomUUID()} value="print(1)" onChange={() => {}} language="python" label="Python source" active testId="python-code"/>);
    expect(editor().state.facet(EditorView.cspNonce)).toBe(nonce);
    expect([...document.querySelectorAll("style")].some(style => style.nonce === nonce)).toBe(true);
  });

  it("restores selection, scroll and undo history with the current callback after a route remount", () => {
    const identity = "python-" + crypto.randomUUID();
    let draft = "print('draft')";
    const original = draft;
    const firstChange = vi.fn((value: string) => { draft = value; });
    const first = render(<CodeEditor identity={identity} value={draft} onChange={firstChange} language="python" label="Python source" active testId="python-code"/>);
    const firstEditor = editor();
    act(() => { firstEditor.dispatch({ changes: { from: draft.length, insert: "\nprint(2)" }, selection: { anchor: 2, head: 7 } }); });
    firstEditor.scrollDOM.scrollTop = 92; firstEditor.scrollDOM.scrollLeft = 18;
    expect(firstChange).toHaveBeenCalledOnce();
    first.unmount();
    const nextChange = vi.fn((value: string) => { draft = value; });
    render(<CodeEditor identity={identity} value={draft} onChange={nextChange} language="python" label="Python source" active testId="python-code"/>);
    const nextEditor = editor();
    expect(nextEditor.state.selection.main.anchor).toBe(2);
    expect(nextEditor.state.selection.main.head).toBe(7);
    expect(nextEditor.scrollDOM.scrollTop).toBe(92);
    expect(nextEditor.scrollDOM.scrollLeft).toBe(18);
    act(() => { expect(undo(nextEditor)).toBe(true); });
    expect(nextChange).toHaveBeenCalledOnce();
    expect(nextChange).toHaveBeenLastCalledWith(original);
    expect(firstChange).toHaveBeenCalledOnce();
  });

  it("keeps separate editor state when workspace identity changes and does not echo external updates", () => {
    const identity = "workspace-" + crypto.randomUUID();
    const onChange = vi.fn();
    const view = render(<CodeEditor identity={identity + "-a"} value="source A" onChange={onChange} language="python" label="Python source" active testId="python-code"/>);
    act(() => { editor().dispatch({ selection: { anchor: 3 } }); });
    view.rerender(<CodeEditor identity={identity + "-b"} value="source B" onChange={onChange} language="python" label="Python source" active={false} testId="python-code"/>);
    expect(editor().state.doc.toString()).toBe("source B");
    view.rerender(<CodeEditor identity={identity + "-a"} value="source A" onChange={onChange} language="python" label="Python source" active testId="python-code"/>);
    expect(editor().state.selection.main.anchor).toBe(3);
    view.rerender(<CodeEditor identity={identity + "-a"} value="external update" onChange={onChange} language="python" label="Python source" active testId="python-code"/>);
    expect(editor().state.doc.toString()).toBe("external update");
    expect(onChange).not.toHaveBeenCalled();
  });
});
