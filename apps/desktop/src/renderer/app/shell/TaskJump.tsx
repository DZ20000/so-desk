import { useMemo, useState, type ReactElement } from "react";
import { Autocomplete, ListBox, ListBoxItem, useFilter } from "react-aria-components";
import { sortEntries, taskBoardState, taskGlyph } from "../../features/tasks/model.js";
import { useTasksT } from "../../features/tasks/messages.js";
import { useTaskWorkspace } from "../../features/tasks/queries.js";
import { intents } from "../../state/router.js";
import { createStore, useStore } from "../../state/store.js";
import { Dialog, SearchField, StatusGlyph } from "../../ui/index.js";
import { useShellT } from "./messages.js";

const jumpOpen = createStore(false);
export function openTaskJump(): void { jumpOpen.set(true); }

/** Ctrl+K: find any task by title or project and open its exact conversation. */
export function TaskJump(): ReactElement {
  const t = useShellT();
  const tt = useTasksT();
  const open = useStore(jumpOpen);
  const [query, setQuery] = useState("");
  const { contains } = useFilter({ sensitivity: "base" });
  const { entries } = useTaskWorkspace();
  const sorted = useMemo(() => sortEntries(entries), [entries]);
  const close = () => { jumpOpen.set(false); setQuery(""); };
  return (
    <Dialog title={t("shell.jump.title")} isOpen={open} onOpenChange={(next) => { if (!next) close(); }} className="shell-jump">
      <Autocomplete inputValue={query} onInputChange={setQuery} filter={contains}>
        <SearchField label={t("shell.jump.search")} placeholder={t("shell.jump.search")} value={query} onChange={setQuery} />
        <ListBox
          aria-label={t("shell.jump.results")}
          className="sv-listbox shell-jump-list"
          items={sorted}
          renderEmptyState={() => <p className="shell-jump-empty">{t("shell.jump.empty")}</p>}
          onAction={(key) => { close(); intents.openTask(String(key)); }}
        >
          {(entry) => (
            <ListBoxItem id={entry.task.id} textValue={`${entry.task.title} ${entry.projectName}`} className="sv-option shell-jump-item" data-task-id={entry.task.id}>
              <StatusGlyph kind={taskGlyph(entry.task)} />
              <span className="shell-jump-text">
                <span className="sv-truncate">{entry.task.title}</span>
                <span className="shell-jump-meta sv-truncate">{entry.projectName} · {tt(`tasks.state.${taskBoardState(entry.task)}`)}</span>
              </span>
            </ListBoxItem>
          )}
        </ListBox>
      </Autocomplete>
    </Dialog>
  );
}
