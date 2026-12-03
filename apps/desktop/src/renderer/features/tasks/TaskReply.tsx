import { useEffect, useRef, useState, type ReactElement } from "react";
import type { DesktopTaskMessage, TaskReplyBlock, TaskReplyLeaf } from "@sovereign/control-plane-contract";
import { desktopApi } from "../../platform/bridge.js";
import { Button, Dialog, Segmented } from "../../ui/index.js";
import { defineMessages } from "../../i18n/index.js";
import { AgentMarkdown } from "./AgentMarkdown.js";
import { afterTaskWrite } from "./write-effects.js";
import { queryClient, queryKeys } from "../../state/query.js";

const messages = defineMessages({
  "tasks.reply.tabs": { en: "Reply sections", "zh-CN": "回复内容" },
  "tasks.reply.open": { en: "View {name}", "zh-CN": "查看 {name}" },
  "tasks.reply.loading": { en: "Loading image…", "zh-CN": "正在读取图片…" },
  "tasks.reply.imageFailed": { en: "Image unavailable. The saved reference remains available below.", "zh-CN": "图片暂不可用，可查看下方保存的文件引用。" },
  "tasks.reply.retry": { en: "Try again", "zh-CN": "重试" },
  "tasks.reply.answered": { en: "Answered · {answer}", "zh-CN": "已回答 · {answer}" },
  "tasks.reply.answerFailed": { en: "Could not confirm the answer. Try again to check the same question.", "zh-CN": "暂未确认答案，可重试核对同一问题。" },
  "tasks.reply.unsupported": { en: "This host cannot submit reply choices.", "zh-CN": "当前主机暂不支持点选回答。" },
});

function ReplyImage({ taskId, originTaskId, block }: { readonly taskId: string; readonly originTaskId: string; readonly block: Extract<TaskReplyLeaf, { type: "image" }> }): ReactElement {
  const t = messages.useT();
  const [src, setSrc] = useState<string | null>(null), [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0), [open, setOpen] = useState(false);
  useEffect(() => {
    let active = true; setSrc(null); setFailed(false);
    const preview = desktopApi().previewTaskImage;
    if (!preview) { setFailed(true); return; }
    void (async () => {
      let offset = 0, mime = "", total = 0;
      const parts: string[] = [];
      while (active) {
        const image = await (originTaskId === taskId ? preview(taskId, block.attachmentId, offset) : preview(taskId, block.attachmentId, offset, originTaskId));
        if (!active) return;
        if (!["image/png", "image/jpeg", "image/webp"].includes(image.mimeType) || !/^[A-Za-z0-9+/]+={0,2}$/u.test(image.imageBase64)) throw new Error("Invalid image preview");
        if (mime && mime !== image.mimeType) throw new Error("Image type changed");
        mime = image.mimeType;
        const bytes = atob(image.imageBase64).length;
        total += bytes;
        if (total > 6 * 1024 * 1024 || image.offsetBytes !== undefined && image.offsetBytes !== offset) throw new Error("Invalid image range");
        parts.push(image.imageBase64);
        if (image.nextOffsetBytes == null) {
          if (image.sizeBytes !== undefined && total !== image.sizeBytes) throw new Error("Incomplete image");
          setSrc("data:" + mime + ";base64," + parts.join("")); return;
        }
        if (image.nextOffsetBytes !== offset + bytes || bytes % 3 !== 0) throw new Error("Invalid next image range");
        offset = image.nextOffsetBytes;
      }
    })().catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [taskId, originTaskId, block.attachmentId, attempt]);
  return <figure className="task-reply-image">
    {src ? <button type="button" className="task-reply-image-open" aria-label={t("tasks.reply.open", { name: block.alt })} onClick={() => setOpen(true)}>
      <img src={src} alt={block.alt} onError={() => { setSrc(null); setFailed(true); }} />
    </button> : <div role="status">{failed ? t("tasks.reply.imageFailed") : t("tasks.reply.loading")}
      {failed ? <Button size="sm" variant="ghost" onPress={() => setAttempt(value => value + 1)}>{t("tasks.reply.retry")}</Button> : null}</div>}
    {block.alt ? <figcaption>{block.alt}</figcaption> : null}
    {open && src ? <Dialog title={block.alt} isOpen onOpenChange={setOpen}>
      <img className="task-reply-image-detail" src={src} alt={block.alt} />
    </Dialog> : null}
  </figure>;
}

function Leaf({ message, conversationTaskId, block }: { readonly message: DesktopTaskMessage; readonly conversationTaskId: string; readonly block: TaskReplyLeaf }): ReactElement {
  return block.type === "markdown" ? <AgentMarkdown text={block.text} /> : <ReplyImage taskId={conversationTaskId} originTaskId={message.taskId} block={block} />;
}
function ReplyTabs({ message, conversationTaskId, block }: { readonly message: DesktopTaskMessage; readonly conversationTaskId: string; readonly block: Extract<TaskReplyBlock, { type: "tabs" }> }): ReactElement {
  const t = messages.useT(), [selected, setSelected] = useState(block.tabs[0]!.id);
  const current = block.tabs.find(tab => tab.id === selected) ?? block.tabs[0]!;
  return <section className="task-reply-tabs">
    <Segmented label={t("tasks.reply.tabs")} value={current.id} options={block.tabs.map(tab => ({ value: tab.id, label: tab.label }))} onChange={setSelected} />
    <div role="region" aria-label={current.label}>{current.blocks.map((leaf, index) => <Leaf key={index} message={message} conversationTaskId={conversationTaskId} block={leaf} />)}</div>
  </section>;
}
function ReplyChoices({ message, taskId, block }: { readonly message: DesktopTaskMessage; readonly taskId: string; readonly block: Extract<TaskReplyBlock, { type: "choices" }> }): ReactElement {
  const t = messages.useT(), sending = useRef(false);
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const [saved, setSaved] = useState(block.answer);
  const answer = block.answer ?? saved;
  const supported = desktopApi().sendTaskUserMessageWithAttachments !== undefined;
  const choose = async (option: { readonly id: string; readonly label: string }) => {
    if (sending.current || answer || !supported) return;
    sending.current = true; setBusy(true); setFailed(false);
    try {
      const detail = await desktopApi().sendTaskUserMessageWithAttachments!({ taskId, content: option.label,
        attachmentIds: [], requestId: crypto.randomUUID(), replyAnswer: { messageId: message.id, questionId: block.questionId, optionId: option.id } });
      if (detail.task.id !== taskId) throw new Error("Wrong Task receipt");
      const question = detail.messages.find(item => item.id === message.id)?.blocks?.find(item => item.type === "choices" && item.questionId === block.questionId);
      const confirmed = detail.replyAnswerReceipt;
      const selected = confirmed?.sourceMessageId === message.id && confirmed.questionId === block.questionId ? confirmed
        : question?.type === "choices" ? question.answer : undefined;
      if (!selected || selected.optionId !== option.id || selected.label !== option.label) throw new Error("Missing answer receipt");
      const receipt = detail.userMessageReceipt?.id === selected.messageId ? detail.userMessageReceipt
        : detail.messages.find(item => item.id === selected.messageId && item.role === "user");
      if (!receipt && confirmed?.messageId !== selected.messageId) throw new Error("Missing user message");
      setSaved(selected);
      if (receipt) afterTaskWrite({ kind: "saved", taskId, attemptId: 0, receipt });
      else void queryClient.invalidateQueries({ queryKey: queryKeys.taskDetail(taskId) });
    } catch { setFailed(true); } finally { sending.current = false; setBusy(false); }
  };
  return <section className="task-reply-choices" aria-label={block.prompt}>
    <p>{block.prompt}</p>
    {answer ? <p role="status" className="tasks-muted">{t("tasks.reply.answered", { answer: answer.label })}</p>
      : <div className="task-reply-options">{block.options.map(option => <Button key={option.id} size="sm" variant="secondary"
        isDisabled={busy || !supported} onPress={() => { void choose(option); }}>{option.label}</Button>)}</div>}
    {!supported ? <p className="tasks-muted">{t("tasks.reply.unsupported")}</p> : null}
    {failed ? <p role="status">{t("tasks.reply.answerFailed")}</p> : null}
  </section>;
}
/** Agent chooses block order and content. Legacy records retain their Markdown body. */
export function TaskReply({ message, conversationTaskId = message.taskId }: { readonly message: DesktopTaskMessage; readonly conversationTaskId?: string }): ReactElement {
  if (!message.blocks?.length) return <AgentMarkdown text={message.content} />;
  return <div className="task-reply">{message.blocks.map((block, index) => block.type === "tabs"
    ? <ReplyTabs key={index} message={message} conversationTaskId={conversationTaskId} block={block} /> : block.type === "choices"
      ? <ReplyChoices key={block.questionId} message={message} taskId={conversationTaskId} block={block} /> : <Leaf key={index} message={message} conversationTaskId={conversationTaskId} block={block} />)}</div>;
}
