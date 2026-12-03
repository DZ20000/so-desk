import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { TaskReplyBlock, DesktopTaskUserMessageWithAttachmentsInput } from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";

const id = z.string().min(1).max(128);
const leaf = z.discriminatedUnion("type", [
  z.object({ type: z.literal("markdown"), text: z.string().max(8000) }).strict(),
  z.object({ type: z.literal("image"), attachmentId: z.string().uuid(), alt: z.string().max(512) }).strict(),
]);
const pathLeaf = z.object({ type: z.literal("image"), path: z.string().min(1).max(4096), alt: z.string().max(512) }).strict();
const choices = z.object({ type: z.literal("choices"), questionId: id, prompt: z.string().min(1).max(8000),
  options: z.array(z.object({ id, label: z.string().min(1).max(512) }).strict()).min(1).max(16) }).strict();
const blocksSchema = <T extends z.ZodType>(item: T) => z.array(z.union([item,
  z.object({ type: z.literal("tabs"), tabs: z.array(z.object({ id, label: z.string().min(1).max(160), blocks: z.array(item).min(1).max(16) }).strict()).min(1).max(8) }).strict(), choices,
])).max(32).superRefine((value, ctx) => {
  const blocks = value as readonly TaskReplyBlock[];
  const questions = blocks.filter(b => b.type === "choices").map(b => b.questionId);
  if (new Set(questions).size !== questions.length) ctx.addIssue({ code: "custom", message: "Question identities must be unique." });
  for (const b of blocks) {
    const items = b.type === "tabs" ? b.tabs : b.type === "choices" ? b.options : [];
    if (new Set(items.map(i => i.id)).size !== items.length) ctx.addIssue({ code: "custom", message: "Item identities must be unique." });
  }
});
export const taskReplyBlocksSchema = blocksSchema(leaf);
export const taskReplyInputSchema = blocksSchema(z.union([leaf, pathLeaf]));
export type TaskReplyInput = z.infer<typeof taskReplyInputSchema>;
export function replyImageIds(blocks: readonly TaskReplyBlock[]): string[] {
  return [...new Set(blocks.flatMap(b => b.type === "image" ? [b.attachmentId] : b.type === "tabs"
    ? b.tabs.flatMap(t => t.blocks.flatMap(l => l.type === "image" ? [l.attachmentId] : [])) : []))];
}
/** Uses the existing durable user-send request, with a host-derived identity per question. */
export class TaskReplyStore {
  constructor(readonly db: DatabaseSync, readonly includes: (taskId: string, sourceTaskId: string) => boolean = (id, source) => id === source) {}
  answer(input: DesktopTaskUserMessageWithAttachmentsInput): DesktopTaskUserMessageWithAttachmentsInput {
    if (input.replyAnswer === undefined) return input;
    const target = z.object({ messageId: z.string().uuid(), questionId: id, optionId: id }).strict().parse(input.replyAnswer);
    const { question, sourceTaskId } = this.question(input.taskId, target.messageId, target.questionId);
    const option = question.options.find(o => o.id === target.optionId);
    if (!option || input.attachmentIds.length || input.content !== option.label) throw new RuntimeError("INVALID_INPUT", "The answer does not match this Task question.", 400);
    if (question.answer && question.answer.optionId !== option.id) throw new RuntimeError("TASK_MESSAGE_REPLAY_MISMATCH", "This question already has an answer.", 409);
    const hash = createHash("sha256").update(JSON.stringify([sourceTaskId, target.messageId, target.questionId])).digest("hex");
    const requestId = [hash.slice(0,8),hash.slice(8,12),hash.slice(12,16),hash.slice(16,20),hash.slice(20,32)].join("-");
    return { ...input, requestId };
  }
  saveAnswer(input: DesktopTaskUserMessageWithAttachmentsInput, messageId: string): void {
    if (!input.replyAnswer) return;
    this.answer(input); // Recheck inside the caller's transaction.
    const { blocks, question, sourceTaskId } = this.question(input.taskId, input.replyAnswer.messageId, input.replyAnswer.questionId);
    if (question.answer) {
      if (question.answer.messageId !== messageId) throw new RuntimeError("TASK_MESSAGE_REPLAY_MISMATCH", "This question already has a durable answer.", 409);
      return;
    }
    const option = question.options.find(o => o.id === input.replyAnswer!.optionId)!;
    const updated = blocks.map(b => b === question ? { ...b, answer: { optionId: option.id, label: option.label, messageId } } : b);
    this.db.prepare("UPDATE task_messages SET reply_blocks_json = ? WHERE task_id = ? AND id = ?")
      .run(JSON.stringify(updated), sourceTaskId, input.replyAnswer.messageId);
  }
  receipt(input: DesktopTaskUserMessageWithAttachmentsInput) {
    if (!input.replyAnswer) return undefined;
    const answer = this.question(input.taskId, input.replyAnswer.messageId, input.replyAnswer.questionId).question.answer;
    return answer ? { ...answer, sourceMessageId: input.replyAnswer.messageId, questionId: input.replyAnswer.questionId } : undefined;
  }
  private question(taskId: string, messageId: string, questionId: string) {
    const row = this.db.prepare("SELECT task_id, reply_blocks_json FROM task_messages WHERE id = ? AND role = 'assistant'").get(messageId) as { task_id: string; reply_blocks_json: string } | undefined;
    if (!row || !this.includes(taskId, row.task_id)) throw new RuntimeError("INVALID_INPUT", "This question does not belong to this Task's authorized history.", 400);
    const blocks = JSON.parse(row?.reply_blocks_json ?? "[]") as TaskReplyBlock[];
    const question = blocks.find(b => b.type === "choices" && b.questionId === questionId);
    if (!question || question.type !== "choices") throw new RuntimeError("INVALID_INPUT", "This Task question is unavailable.", 400);
    return { blocks, question, sourceTaskId: row.task_id };
  }
}
