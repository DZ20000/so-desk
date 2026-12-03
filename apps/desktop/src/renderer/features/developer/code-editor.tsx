import { useLayoutEffect, useRef } from "react";
import { basicSetup } from "codemirror";
import { indentWithTab } from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import { python } from "@codemirror/lang-python";
import { EditorState, Compartment, StateEffect } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { documentNonce } from "../../platform/csp.js";
import { readFeatureState, writeFeatureState } from "../../state/feature-state.js";

const highlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.string, tags.regexp, tags.number, tags.bool, tags.null, tags.variableName,
    tags.propertyName, tags.typeName, tags.className, tags.function(tags.variableName), tags.operator, tags.punctuation],
    color: "var(--fg-primary)" },
  { tag: tags.comment, color: "var(--fg-secondary)", fontStyle: "italic" },
  { tag: tags.invalid, color: "var(--danger-fg)", textDecoration: "underline" },
]);

interface SavedEditor { readonly state: EditorState; readonly top: number; readonly left: number }
export function CodeEditor({ identity, value, onChange, language, label, active, testId }: {
  identity: string; value: string; onChange(value: string): void; language: "python" | "json";
  label: string; active: boolean; testId: string;
}) {
  const parent = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const change = useRef(onChange); change.current = onChange;
  const attributes = useRef(new Compartment());
  const replacing = useRef(false);
  useLayoutEffect(() => {
    if (parent.current === null) return;
    const saved = readFeatureState<SavedEditor>("developer:editor:" + identity);
    const extensions = [basicSetup, language === "python" ? python() : json(), syntaxHighlighting(highlight), EditorState.tabSize.of(2),
        EditorView.cspNonce.of(documentNonce() ?? ""), keymap.of([indentWithTab]),
        attributes.current.of(EditorView.contentAttributes.of({ "aria-label": label, spellcheck: "false" })),
        EditorView.updateListener.of(update => { if (update.docChanged && !replacing.current) change.current(update.state.doc.toString()); })];
    const state = saved ? saved.state.update({ effects: StateEffect.reconfigure.of(extensions) }).state : EditorState.create({ doc: value, extensions });
    const editor = new EditorView({ parent: parent.current, state });
    view.current = editor;
    if (saved) { editor.scrollDOM.scrollTop = saved.top; editor.scrollDOM.scrollLeft = saved.left; }
    return () => {
      writeFeatureState("developer:editor:" + identity, { state: editor.state, top: editor.scrollDOM.scrollTop, left: editor.scrollDOM.scrollLeft });
      editor.destroy(); view.current = null;
    };
  }, [identity, language]);
  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor || editor.state.doc.toString() === value) return;
    replacing.current = true;
    try { editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value } }); }
    finally { replacing.current = false; }
  }, [value, identity]);
  useLayoutEffect(() => {
    const editor = view.current;
    if (editor) {
      editor.dispatch({ effects: attributes.current.reconfigure(EditorView.contentAttributes.of({ "aria-label": label, spellcheck: "false" })) });
      if (active) editor.requestMeasure();
    }
  }, [label, active, identity]);
  return <div className="developer-code" data-testid={testId} ref={parent}/>;
}
