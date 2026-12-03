import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import type { DesktopTaskAttachmentInspection, DesktopTaskAttachmentReference } from "../../../shared.js";
import { formatDateTime } from "../../i18n/index.js";
import { desktopApi } from "../../platform/bridge.js";
import { Button, IconButton } from "../../ui/index.js";
import { useAttachmentsT } from "./attachment-messages.js";
import { taskMessages, type TaskMessageSnapshot } from "./domain/index.js";
import {
  inspectTaskAttachmentReferences, taskAttachmentCapabilities, TaskAttachmentError, type TaskAttachmentProblem,
} from "./domain/attachments.js";
import "./attachments.css";

export type AttachmentSupport = "checking" | "supported" | "unsupported";
export function useAttachmentSupport(taskId: string): AttachmentSupport {
  const [support, setSupport] = useState<AttachmentSupport>("checking");
  useEffect(() => {
    let current = true;
    setSupport("checking");
    void taskAttachmentCapabilities(desktopApi()).then(
      () => { if (current) setSupport("supported"); },
      () => { if (current) setSupport("unsupported"); },
    );
    return () => { current = false; };
  }, [taskId]);
  return support;
}

/** Native file-drop clipboard data wins over text; plain text pastes retain native textarea behavior. */
export function isFileReferencePaste(data: DataTransfer): boolean {
  return data.files.length > 0 || Array.from(data.items).some(item => item.kind === "file") ||
    Array.from(data.types).includes("Files") || data.getData("text/plain").length === 0;
}

export function AttachmentIcon({ kind }: { readonly kind: "file" | "image" | "attach" }): ReactElement {
  return <span className="task-attachment-icon" data-kind={kind} aria-hidden="true" />;
}

function referenceKind(reference: DesktopTaskAttachmentReference): "file" | "image" {
  return reference.mediaType?.startsWith("image/") === true ? "image" : "file";
}

function problemKey(problem: TaskAttachmentProblem) {
  switch (problem) {
    case "unsupported": return "attachments.unsupported" as const;
    case "invalid": return "attachments.invalid" as const;
    case "limit": return "attachments.limit" as const;
    case "unavailable": return "attachments.unavailable" as const;
    case "empty": return "attachments.empty" as const;
    default: return "attachments.prepareFailed" as const;
  }
}
function inspectionKey(state: DesktopTaskAttachmentInspection["state"]) {
  switch (state) {
    case "available": return "attachments.available" as const;
    case "missing": return "attachments.missing" as const;
    case "changed": return "attachments.changed" as const;
    case "denied": return "attachments.denied" as const;
  }
}

export function AttachmentComposer({ snapshot, support, action }: {
  readonly snapshot: TaskMessageSnapshot; readonly support: AttachmentSupport; readonly action?: ReactNode;
}): ReactElement {
  const t = useAttachmentsT();
  const { taskId, draft, preparingAttachments, attachmentError, attachmentInspections } = snapshot;
  const locked = preparingAttachments || snapshot.send.phase === "sending";
  const prepareLocked = locked || (snapshot.send.phase === "uncertain" && snapshot.send.attempt.batchId !== null);
  const prepare = (mode: "choose" | "paste") => { void taskMessages.prepareAttachments(taskId, mode, desktopApi()); };
  return (
    <div className="task-attachment-composer" data-testid="attachment-composer" data-support={support}>
      {draft.attachments.length === 0 ? null : (
        <ul className="task-attachment-drafts" aria-label={t("attachments.draft.label")} data-testid="attachment-drafts">
          {draft.attachments.map(reference => {
            const inspected = attachmentInspections.find(item => item.reference.id === reference.id);
            return <li className="task-attachment-draft" key={reference.id} data-attachment-id={reference.id}>
              <div className="task-attachment-row">
                <AttachmentIcon kind={referenceKind(reference)} />
                <div className="task-attachment-identity" title={reference.path}>
                  <strong>{reference.name}</strong>
                  <span>{t(reference.source === "file" ? "attachments.source.file" : "attachments.source.image")}</span>
                  {reference.scope === "single-file" ? <span>{t("attachments.scope.single")}</span> : null}
                </div>
                <IconButton icon="dismiss" label={t("attachments.action.remove", { name: reference.name })}
                  isDisabled={locked} data-testid="attachment-remove"
                  onPress={() => taskMessages.removeAttachment(taskId, reference.id)} />
              </div>
              {inspected === undefined || inspected.state === "available" ? null : (
                <div className="task-attachment-notice" role="status">
                  <code>{reference.path}</code><span>{t(inspectionKey(inspected.state))}</span>
                </div>
              )}
            </li>;
          })}
        </ul>
      )}
      <div className="task-attachment-actions">
        <IconButton size="sm" icon="attach" label={t("attachments.action.add")}
          isDisabled={prepareLocked || support !== "supported"} data-testid="attachment-add" onPress={() => prepare("choose")} />
        <IconButton size="sm" icon="clipboard-paste" label={t("attachments.action.paste")}
          isDisabled={prepareLocked || support !== "supported"} data-testid="attachment-paste" onPress={() => prepare("paste")} />
        {action === undefined ? null : <span className="task-attachment-send">{action}</span>}
      </div>
      {preparingAttachments ? <p className="task-attachment-help" role="status">{t("attachments.preparing")}</p> : null}
      {attachmentError !== null ? <p className="task-attachment-help" role="alert">{t(problemKey(attachmentError))}</p>
        : support === "unsupported" ? <p className="task-attachment-help" role="status">
          {t(draft.attachments.length > 0 ? "attachments.unsupported" : "attachments.unsupportedShort")}</p> : null}
      {attachmentError === "unavailable" || attachmentError === "invalid" ? (
        <Button size="sm" variant="secondary" isDisabled={prepareLocked || support !== "supported"} onPress={() => prepare("choose")}>
          {t("attachments.action.reselect")}
        </Button>
      ) : null}
      {draft.attachments.length === 0 ? null : <p className="task-attachment-help">{t("attachments.hint")}</p>}
    </div>
  );
}

function MessageAttachment({ reference, conversationTaskId = reference.taskId, allowInspection }: {
  readonly reference: DesktopTaskAttachmentReference; readonly allowInspection: boolean; readonly conversationTaskId?: string | undefined;
}): ReactElement {
  const t = useAttachmentsT();
  const [state, setState] = useState<DesktopTaskAttachmentInspection["state"] | "unchecked" | "checking" | "failed" | "unsupported">("unchecked");
  const inspect = () => {
    if (!allowInspection || state === "checking") return;
    setState("checking");
    void inspectTaskAttachmentReferences(reference.taskId, [reference], desktopApi(), conversationTaskId).then(
      result => setState(result[0]?.state ?? "failed"),
      error => setState(error instanceof TaskAttachmentError && error.problem === "unsupported" ? "unsupported" : "failed"),
    );
  };
  return (
    <li className="task-attachment-message" data-testid="message-attachment" data-attachment-id={reference.id} data-reference-state={state}>
      <div className="task-attachment-row">
        <AttachmentIcon kind={referenceKind(reference)} /><strong className="task-attachment-name">{reference.name}</strong>
      </div>
      <p className="task-attachment-meta">{t(reference.source === "file" ? "attachments.source.file" : "attachments.source.image")}</p>
      <code className="task-attachment-path">{reference.path}</code>
      {allowInspection ? <Button size="sm" variant="ghost" busy={state === "checking"} onPress={inspect} data-testid="attachment-inspect">
        {t("attachments.action.inspect")}
      </Button> : null}
      {state === "unchecked" ? null : <div className="task-attachment-notice" role="status">
        <span>{state === "checking" ? t("attachments.checking") : state === "failed" ? t("attachments.inspectionFailed") :
          state === "unsupported" ? t("attachments.unsupportedShort") : t(inspectionKey(state))}</span>
        <span>{t(reference.scope === "workspace" ? "attachments.scope.workspace" : "attachments.scope.single")}</span>
        <span>{t("attachments.details", { bytes: reference.sizeBytes, time: formatDateTime(reference.modifiedAt) })}</span>
        <span>{t("attachments.savedHint")}</span>
      </div>}
    </li>
  );
}

export function MessageAttachments({ references, conversationTaskId, allowInspection = true }: {
  readonly references: readonly DesktopTaskAttachmentReference[]; readonly allowInspection?: boolean; readonly conversationTaskId?: string;
}): ReactElement | null {
  const t = useAttachmentsT();
  if (references.length === 0) return null;
  return <>
    <ul className="task-attachment-messages" aria-label={t("attachments.message.label")}>
      {references.map(reference => <MessageAttachment key={reference.id} reference={reference} conversationTaskId={conversationTaskId} allowInspection={allowInspection} />)}
    </ul>
    {allowInspection ? null : <p className="task-attachment-help">{t("attachments.inspectInWorkbench")}</p>}
  </>;
}
