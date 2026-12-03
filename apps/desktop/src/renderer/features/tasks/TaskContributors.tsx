import type { ReactElement } from "react";
import type { TaskParticipant } from "@sovereign/control-plane-contract";
import { useParticipantT } from "./participant-messages.js";
import "./participants.css";

/** Assignment reports are separate from measured execution and from the owner's task progress. */
export function TaskContributors({ taskId, participants }: {
  readonly taskId: string;
  readonly participants: readonly TaskParticipant[] | undefined;
}): ReactElement | null {
  const t = useParticipantT();
  if (!participants?.length) return null;
  const heading = `task-contributors-${taskId}`;
  return (
    <section className="task-contributors" aria-labelledby={heading}>
      <h3 id={heading} className="sv-group-title">{t("tasks.participants.title", { count: participants.length })}</h3>
      <p className="task-contributors-note">{t("tasks.participants.description")}</p>
      <ul className="task-contributors-list">
        {participants.map(member => (
          <li key={member.id} className="task-contributor" data-state={member.state}>
            <div className="task-contributor-heading">
              <strong title={member.agentId}>{member.agentName}</strong>
              <span>{t(`tasks.participants.state.${member.state}`)}</span>
            </div>
            <p className="task-contributor-assignment">{member.assignment || t("tasks.participants.unassigned")}</p>
            <p className="task-contributors-note">{member.state === "active"
              ? t("tasks.participants.reported", { status: t(`tasks.participants.work.${member.workStatus}`) })
              : t(member.state === "requested" ? "tasks.participants.pending" : "tasks.participants.inactive")}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
