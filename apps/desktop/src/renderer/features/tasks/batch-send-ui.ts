import { createStore, useStore } from "../../state/store.js";

const dialog = createStore<{ readonly open: boolean; readonly candidateIds: readonly string[] | null }>({ open: false, candidateIds: null });
export function openTaskBatchDialog(candidateIds?: readonly string[]): void {
  dialog.set({ open: true, candidateIds: candidateIds === undefined ? null : [...candidateIds] });
}
export function setTaskBatchDialogOpen(open: boolean): void { dialog.set(previous => ({ ...previous, open })); }
export function useTaskBatchDialog() { return useStore(dialog); }
