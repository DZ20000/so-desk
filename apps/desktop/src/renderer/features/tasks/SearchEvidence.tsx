import type { ReactElement } from "react";
import type { DesktopTaskListItem } from "../../../shared.js";
import { useTaskSearchT } from "./search-messages.js";

export function SearchEvidence({ task }: { readonly task: DesktopTaskListItem }): ReactElement | null {
  const t = useTaskSearchT(), match = task.searchMatch;
  if (!match) return null;
  const excerpts = [...new Map((task.matchEvidence ?? []).map(hit =>
    [JSON.stringify([hit.field, hit.sourceTaskId, hit.messageSequence, hit.excerpt]), hit] as const)).values()];
  return <div className="tasks-search-evidence" data-testid="task-search-evidence" data-task-id={task.id}>
    <p>{t(match.kind === "literal" ? "search.literal" : "search.related")} · {t("search.matched", { terms: match.matchedTerms.join("、") })}
      {match.unmatchedTerms.length > 0 ? " · " + t("search.missing", { terms: match.unmatchedTerms.join("、") }) : ""}</p>
    {excerpts.map((hit, index) => <p key={index} data-source-task-id={hit.sourceTaskId}>
      {t(hit.field === "message" && hit.sourceTaskId !== undefined && hit.sourceTaskId !== task.id ? "search.mergedMessage" : `search.${hit.field}`)}
      {": "}{hit.truncated ? "…" : ""}{hit.excerpt}{hit.truncated ? "…" : ""}
    </p>)}
  </div>;
}
