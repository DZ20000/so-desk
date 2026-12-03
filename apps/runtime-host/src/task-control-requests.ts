import type { ControlPlaneController } from "@sovereign/control-plane";
import type { ControlRequestMethod, DesktopTaskArchiveFilter, DesktopTaskWorkspaceSearch, DesktopTaskOrganizationCommand, ShellRequestMethod, TaskContinuationBindInput, TaskContinuationListInput,
  TaskContinuationRetryInput, TaskContinuationUnbindInput } from "@sovereign/control-plane-contract";
import { handleTaskAttachmentRequest } from "./task-attachments.js";
import { requiredRecord, requiredString, boundedLimit } from "./request-values.js";

export function handleTaskControlRequest(active: ControlPlaneController, method: ControlRequestMethod,
  params: unknown, callShell: (method: ShellRequestMethod, params: unknown) => Promise<unknown>): unknown {
  switch (method) {
    case "tasks.snapshot": {
      const record = requiredRecord(params, "Task snapshot parameters");
      const offset = record.offset === undefined ? 0 : record.offset;
      const limit = record.limit === undefined ? 64 : record.limit;
      if (
        !Number.isSafeInteger(offset) ||
        (offset as number) < 0
      ) {
        throw new Error(
          "Task snapshot offset must be a non-negative safe integer.",
        );
      }
      if (
        !Number.isSafeInteger(limit) ||
        (limit as number) < 1 ||
        (limit as number) > 100
      ) {
        throw new Error(
          "Task snapshot limit must be an integer from 1 through 100.",
        );
      }
      return active.taskWorkspaceSnapshot(offset as number, limit as number, record.archiveFilter as DesktopTaskArchiveFilter | undefined,
        record.query === undefined && record.searchMode === undefined && record.cursor === undefined ? undefined : { query: record.query, searchMode: record.searchMode, cursor: record.cursor } as DesktopTaskWorkspaceSearch);
    }
    case "tasks.organize":
      return active.organizeTasks(requiredRecord(params, "Task organization parameters") as unknown as DesktopTaskOrganizationCommand);
    case "tasks.get": {
      const record = requiredRecord(params, "Task detail parameters");
      const taskId = requiredString(record.taskId, "Task id", 128);
      const messageLimit =
        record.messageLimit === undefined
          ? 200
          : boundedLimit(record.messageLimit, 500);
      if (record.summaryId !== undefined) {
        const summaryId = requiredString(record.summaryId, "Stage summary id", 128);
        const after = record.afterSequence ?? 0;
        if (!Number.isSafeInteger(after) || (after as number) < 0) throw new Error("Stage summary cursor must be a nonnegative safe integer.");
        const sourceId = record.sourceTaskId === undefined ? taskId : active.taskHistorySource(taskId, requiredString(record.sourceTaskId, "History source task", 128)).id;
        return active.taskSummaryMessages(sourceId, summaryId, after as number, Math.min(messageLimit, 100));
      }
      if (record.beforeCursor !== undefined) {
        if (record.beforeSequence !== undefined) throw new Error("Choose a sequence or merged-history cursor.");
        return active.taskDetail(taskId, messageLimit, requiredString(record.beforeCursor, "History cursor", 2048));
      }
      const beforeSequence = record.beforeSequence;
      if (beforeSequence !== undefined && (!Number.isSafeInteger(beforeSequence) || (beforeSequence as number) < 1)) {
        throw new Error("Conversation cursor must be a positive safe integer.");
      }
      return active.taskDetail(taskId, messageLimit, beforeSequence as number | undefined);
    }
    case "tasks.coordination.operator-inbox": {
      const record = requiredRecord(
        params,
        "Task coordination operator inbox parameters",
      );
      const taskId = requiredString(record.taskId, "Task id", 128);
      const beforeSequence = record.beforeSequence;
      const limit = record.limit === undefined ? 50 : record.limit;
      if (
        beforeSequence !== undefined &&
        (!Number.isSafeInteger(beforeSequence) ||
          (beforeSequence as number) < 1)
      ) {
        throw new Error(
          "Coordination inbox cursor must be a positive safe integer.",
        );
      }
      if (
        !Number.isSafeInteger(limit) ||
        (limit as number) < 1 ||
        (limit as number) > 100
      ) {
        throw new Error(
          "Coordination inbox limit must be an integer from 1 through 100.",
        );
      }
      return active.taskCoordinationInbox(
        taskId,
        beforeSequence as number | undefined,
        limit as number,
      );
    }
    case "tasks.attachments.capabilities":
    case "tasks.attachments.choose":
    case "tasks.attachments.paste":
    case "tasks.attachments.preview-image":
    case "tasks.attachments.inspect":
    case "tasks.message.user.with-attachments":
      return handleTaskAttachmentRequest(active, method, params, callShell);
    case "tasks.message.user": {
      const record = requiredRecord(params, "Task message parameters");
      return active.addTaskUserMessage(
        requiredString(record.taskId, "Task id", 128),
        requiredString(record.content, "Task message", 8_000),
      );
    }
    case "tasks.continuation.read": {
      const record = requiredRecord(params, "Task continuation parameters");
      return active.taskContinuation().status(requiredString(record.taskId, "Task id", 128));
    }
    case "tasks.continuation.targets":
      return active.taskContinuation().listTargets(requiredRecord(params, "Conversation discovery parameters") as unknown as TaskContinuationListInput);
    case "tasks.continuation.bind":
      return active.taskContinuation().bind(requiredRecord(params, "Conversation binding parameters") as unknown as TaskContinuationBindInput);
    case "tasks.continuation.unbind":
      return active.taskContinuation().unbind(requiredRecord(params, "Conversation unbinding parameters") as unknown as TaskContinuationUnbindInput);
    case "tasks.continuation.retry":
      return active.taskContinuation().retry(requiredRecord(params, "Conversation retry parameters") as unknown as TaskContinuationRetryInput);
    default: throw new Error("Unsupported task control method.");
  }
}
