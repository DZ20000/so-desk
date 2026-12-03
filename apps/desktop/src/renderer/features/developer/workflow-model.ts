import type { DesktopWorkflowStep } from "../../../shared.js";
import { DeveloperInputError, integerRange } from "./models.js";
export interface WorkflowTemplate { readonly id: string; readonly label: string; readonly steps: readonly DesktopWorkflowStep[] }
export interface StepEntry { readonly id: string; readonly value: DesktopWorkflowStep }
export interface WorkflowSnapshot { readonly label: string; readonly entries: readonly StepEntry[]; readonly json: string; readonly focusId: string | null }
export interface WorkflowDraft extends WorkflowSnapshot { readonly undo: WorkflowSnapshot | null; readonly expanded: readonly string[] }
export function parseSteps(source: string): readonly DesktopWorkflowStep[] {
  let parsed: unknown;
  try { parsed = JSON.parse(source); } catch { throw new DeveloperInputError("workflowJson"); }
  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 20) throw new DeveloperInputError("workflowCount");
  return parsed.map((value: unknown, index): DesktopWorkflowStep => {
    const fail = (): never => { throw new DeveloperInputError("workflowStep", { step: index + 1 }); };
    if (value === null || typeof value !== "object") return fail();
    const v = value as Record<string, unknown>;
    if (v.kind === "validation" && (v.task === "typecheck" || v.task === "test" || v.task === "build")) return { kind: "validation", task: v.task };
    if (v.kind === "terminal" && typeof v.command === "string" && v.command.trim()) return { kind: "terminal", command: v.command };
    if (v.kind === "python" && typeof v.code === "string" && v.code.trim()) return { kind: "python", code: v.code };
    return fail();
  });
}
export function parseTemplates(values: readonly unknown[]): readonly WorkflowTemplate[] {
  return values.flatMap(value => {
    if (value === null || typeof value !== "object") return [];
    const v = value as Record<string, unknown>;
    if (typeof v.id !== "string" || typeof v.label !== "string") return [];
    try { return [{ id: v.id, label: v.label, steps: parseSteps(JSON.stringify(v.steps)) }]; } catch { return []; }
  });
}
export function defaultStep(kind: DesktopWorkflowStep["kind"]): DesktopWorkflowStep {
  return kind === "validation" ? { kind, task: "typecheck" } : kind === "terminal" ? { kind, command: "" } : { kind, code: "" };
}
export function makeEntries(steps: readonly DesktopWorkflowStep[]): readonly StepEntry[] {
  return steps.map(value => ({ id: crypto.randomUUID(), value: { ...value } }));
}
export function initialWorkflow(): WorkflowDraft {
  const steps: readonly DesktopWorkflowStep[] = [{ kind: "validation", task: "typecheck" }, { kind: "validation", task: "test" }];
  const entries = makeEntries(steps);
  return { label: "", entries, json: JSON.stringify(steps, null, 2), undo: null, expanded: entries[0] ? [entries[0].id] : [], focusId: null };
}
export function changeStructure(draft: WorkflowDraft, entries: readonly StepEntry[], focusId: string | null, label = draft.label): WorkflowDraft {
  const removed = draft.entries.find(previous => !entries.some(next => next.id === previous.id))?.id;
  const undoFocus = removed ?? (draft.entries.some(entry => entry.id === focusId) ? focusId : draft.focusId)
    ?? draft.entries.at(-1)?.id ?? null;
  return { label, entries, json: JSON.stringify(entries.map(e => e.value), null, 2),
    undo: { label: draft.label, entries: draft.entries, json: draft.json, focusId: undoFocus },
    expanded: focusId === null ? draft.expanded : [...new Set([...draft.expanded, focusId])], focusId };
}
export function editStep(draft: WorkflowDraft, id: string, value: DesktopWorkflowStep): WorkflowDraft {
  const entries = draft.entries.map(entry => entry.id === id ? { ...entry, value } : entry);
  return { ...draft, entries, json: JSON.stringify(entries.map(e => e.value), null, 2), undo: null, focusId: null };
}
export function undoWorkflow(draft: WorkflowDraft): WorkflowDraft {
  if (draft.undo === null) return draft;
  const focusId = draft.undo.focusId ?? draft.undo.entries[0]?.id ?? null;
  return { ...draft.undo, undo: null, expanded: focusId === null ? [] : [focusId], focusId };
}
export function workflowInput(draft: WorkflowDraft, cwd: string, timeout: string): Readonly<Record<string, unknown>> {
  if (!draft.label.trim()) throw new DeveloperInputError("labelRequired");
  return { label: draft.label.trim(), cwd: cwd.trim(), steps: parseSteps(draft.json), timeoutMs: integerRange(timeout, 1, 3600, "timeoutRange") * 1000 };
}
