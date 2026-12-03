import {
  TASK_COORDINATION_MESSAGE_SCHEMA_VERSION,
  TASK_COORDINATION_OPERATOR_INBOX_SCHEMA_VERSION,
  validateTaskCoordinationMessageCausality,
  type TaskCoordinationDeliveryState,
  type TaskCoordinationKind,
  type TaskCoordinationMessage,
  type TaskCoordinationOperatorInbox,
} from "../../../shared.js";

import { taskAttachmentReferences } from "./domain/attachments.js";

/** Shared read-only coordination validation and merge rules; no DOM or receipt mutations. */
const MESSAGE_KINDS = new Set<TaskCoordinationKind>([
  "message",
  "question",
  "request",
  "handoff",
  "decision",
  "notice",
  "freeze",
  "release-request",
  "release-result",
]);
const DELIVERY_STATES = new Set<TaskCoordinationDeliveryState>([
  "queued",
  "delivered",
  "read",
  "acknowledged",
  "replied",
  "cancelled",
  "expired",
  "recipient-changed",
]);
function safeInteger(value: number, minimum = 0): boolean {
  return Number.isSafeInteger(value) && value >= minimum;
}

function requiredTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function validTimestamp(value: unknown): boolean {
  return value === null || requiredTimestamp(value);
}

function safeSingleLineText(value: unknown, maximum: number): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= maximum &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    })
  );
}

function requiredIdentity(value: unknown): value is string {
  return safeSingleLineText(value, 160) && !/\s/u.test(value);
}

function optionalIdentity(value: unknown): boolean {
  return value === null || requiredIdentity(value);
}

function optionalName(value: unknown): boolean {
  return value === null || safeSingleLineText(value, 160);
}

function validateMessage(
  requestedTaskId: string,
  message: TaskCoordinationMessage,
  previousSequence: number,
  ids: Set<string>,
  generatedAt: string,
): void {
  if (message.schemaVersion !== TASK_COORDINATION_MESSAGE_SCHEMA_VERSION) {
    throw new Error(
      "Coordination inbox returned an unsupported message schema.",
    );
  }
  if (!requiredIdentity(message.id) || ids.has(message.id)) {
    throw new Error(
      "Coordination inbox contains an empty or duplicate message ID.",
    );
  }
  if (
    !safeInteger(message.ordinal, 1) ||
    !safeInteger(message.recipientSequence, 1) ||
    !safeInteger(message.senderSequence, 1) ||
    message.recipientSequence <= previousSequence
  ) {
    throw new Error("Coordination inbox is not in increasing recipient order.");
  }
  if (
    message.recipient.taskId !== requestedTaskId ||
    !requiredIdentity(message.sender.taskId) ||
    !safeSingleLineText(message.sender.taskTitle, 200) ||
    !requiredIdentity(message.sender.sessionId) ||
    !requiredIdentity(message.sender.agentId) ||
    !safeSingleLineText(message.sender.agentName, 160) ||
    !safeSingleLineText(message.recipient.taskTitle, 200) ||
    !optionalIdentity(message.recipient.intendedAgentId) ||
    !optionalName(message.recipient.intendedAgentName) ||
    !optionalIdentity(message.recipient.deliveredSessionId) ||
    !optionalIdentity(message.recipient.deliveredAgentId) ||
    !optionalName(message.recipient.deliveredAgentName) ||
    !requiredIdentity(message.correlationId) ||
    !optionalIdentity(message.replyToMessageId) ||
    typeof message.requiresAcknowledgement !== "boolean" ||
    typeof message.recipient.ownershipCurrent !== "boolean" ||
    typeof message.recipient.principalCurrent !== "boolean"
  ) {
    throw new Error(
      "Coordination inbox contains an invalid participant identity.",
    );
  }
  if (
    !MESSAGE_KINDS.has(message.kind) ||
    !DELIVERY_STATES.has(message.deliveryState)
  ) {
    throw new Error(
      "Coordination inbox contains an unsupported kind or state.",
    );
  }
  if (
    typeof message.content !== "string" ||
    message.content.trim().length === 0 ||
    message.content.length > 8_000 ||
    [...message.content].some((character) => {
      const code = character.charCodeAt(0);
      return (
        (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
        code === 0x7f
      );
    })
  ) {
    throw new Error("Coordination inbox contains invalid message content.");
  }
  if (!requiredTimestamp(message.createdAt)) {
    throw new Error(
      "Coordination inbox contains an invalid creation timestamp.",
    );
  }
  for (const timestamp of [
    message.expiresAt,
    message.deliveredAt,
    message.readAt,
    message.acknowledgedAt,
    message.repliedAt,
    message.cancelledAt,
    message.expiredAt,
  ]) {
    if (!validTimestamp(timestamp)) {
      throw new Error("Coordination inbox contains an invalid timestamp.");
    }
  }
  const references = taskAttachmentReferences(message.sender.taskId, message.attachments);
  if (references.some(reference => reference.scope !== "workspace")) {
    throw new Error("Coordination inbox cannot carry a single-file authorization.");
  }
  validateTaskCoordinationMessageCausality(message, generatedAt);
  ids.add(message.id);
}

export function validateTaskCoordinationSnapshot(
  requestedTaskId: string,
  inbox: TaskCoordinationOperatorInbox,
  maximumMessages: number | null,
): void {
  if (
    inbox.schemaVersion !== TASK_COORDINATION_OPERATOR_INBOX_SCHEMA_VERSION ||
    inbox.taskId !== requestedTaskId ||
    !requiredTimestamp(inbox.generatedAt)
  ) {
    throw new Error("Coordination inbox identity or schema is invalid.");
  }
  if (
    !safeInteger(inbox.pendingCount) ||
    !safeInteger(inbox.unreadCount) ||
    inbox.unreadCount > inbox.pendingCount ||
    !Array.isArray(inbox.messages) ||
    (maximumMessages !== null && inbox.messages.length > maximumMessages)
  ) {
    throw new Error("Coordination inbox count or page size is invalid.");
  }
  const ids = new Set<string>();
  let previousSequence = 0;
  for (const message of inbox.messages) {
    validateMessage(
      requestedTaskId,
      message,
      previousSequence,
      ids,
      inbox.generatedAt,
    );
    previousSequence = message.recipientSequence;
  }
  const expectedFirst = inbox.messages[0]?.recipientSequence ?? null;
  const expectedLast = inbox.messages.at(-1)?.recipientSequence ?? null;
  if (
    inbox.firstSequence !== expectedFirst ||
    inbox.lastSequence !== expectedLast ||
    inbox.truncated !== (inbox.nextBeforeSequence !== null)
  ) {
    throw new Error("Coordination inbox page metadata is inconsistent.");
  }
  if (
    inbox.nextBeforeSequence !== null &&
    (!safeInteger(inbox.nextBeforeSequence, 1) ||
      inbox.nextBeforeSequence !== expectedFirst)
  ) {
    throw new Error("Coordination inbox continuation cursor is invalid.");
  }
}

export function validateTaskCoordinationInbox(
  requestedTaskId: string,
  inbox: TaskCoordinationOperatorInbox,
): void {
  validateTaskCoordinationSnapshot(requestedTaskId, inbox, 100);
}

function mergeCoordinationMessages(
  current: readonly TaskCoordinationMessage[],
  incoming: readonly TaskCoordinationMessage[],
  preferIncoming: boolean,
): TaskCoordinationMessage[] {
  const bySequence = new Map<number, TaskCoordinationMessage>();
  const sequenceById = new Map<string, number>();
  const add = (message: TaskCoordinationMessage, replace: boolean): void => {
    const knownSequence = sequenceById.get(message.id);
    if (
      knownSequence !== undefined &&
      knownSequence !== message.recipientSequence
    ) {
      throw new Error("Coordination inbox message identity changed between pages.");
    }
    const knownMessage = bySequence.get(message.recipientSequence);
    if (knownMessage !== undefined && knownMessage.id !== message.id) {
      throw new Error("Coordination inbox sequence changed between pages.");
    }
    if (knownMessage !== undefined &&
        JSON.stringify(taskAttachmentReferences(knownMessage.sender.taskId, knownMessage.attachments)) !==
        JSON.stringify(taskAttachmentReferences(message.sender.taskId, message.attachments))) {
      throw new Error("Coordination attachment snapshots changed between pages.");
    }
    if (knownMessage === undefined || replace) {
      bySequence.set(message.recipientSequence, message);
    }
    sequenceById.set(message.id, message.recipientSequence);
  };
  for (const message of current) add(message, false);
  for (const message of incoming) add(message, preferIncoming);
  return [...bySequence.values()].sort(
    (left, right) => left.recipientSequence - right.recipientSequence,
  );
}

function mergedSnapshot(
  source: TaskCoordinationOperatorInbox,
  messages: readonly TaskCoordinationMessage[],
  nextBeforeSequence: number | null,
): TaskCoordinationOperatorInbox {
  const result: TaskCoordinationOperatorInbox = {
    ...source,
    messages,
    firstSequence: messages[0]?.recipientSequence ?? null,
    lastSequence: messages.at(-1)?.recipientSequence ?? null,
    nextBeforeSequence,
    truncated: nextBeforeSequence !== null,
  };
  validateTaskCoordinationSnapshot(result.taskId, result, null);
  return result;
}

export function mergeTaskCoordinationLatestPage(
  current: TaskCoordinationOperatorInbox | null,
  latest: TaskCoordinationOperatorInbox,
): TaskCoordinationOperatorInbox {
  validateTaskCoordinationInbox(latest.taskId, latest);
  if (current === null) return latest;
  validateTaskCoordinationSnapshot(current.taskId, current, null);
  if (current.taskId !== latest.taskId) {
    throw new Error("Coordination inbox Task changed while merging pages.");
  }
  const currentFirst = current.messages[0]?.recipientSequence ?? null;
  const latestFirst = latest.messages[0]?.recipientSequence ?? null;
  const currentOwnsOldestBoundary =
    currentFirst !== null &&
    (latestFirst === null || currentFirst < latestFirst);
  return mergedSnapshot(
    latest,
    mergeCoordinationMessages(current.messages, latest.messages, true),
    currentOwnsOldestBoundary
      ? current.nextBeforeSequence
      : latest.nextBeforeSequence,
  );
}

export function mergeTaskCoordinationOlderPage(
  current: TaskCoordinationOperatorInbox,
  older: TaskCoordinationOperatorInbox,
  requestedBeforeSequence: number,
): TaskCoordinationOperatorInbox {
  validateTaskCoordinationSnapshot(current.taskId, current, null);
  validateTaskCoordinationInbox(older.taskId, older);
  if (
    current.taskId !== older.taskId ||
    current.nextBeforeSequence !== requestedBeforeSequence
  ) {
    throw new Error("Coordination inbox cursor changed while loading history.");
  }
  if (
    (older.lastSequence !== null &&
      older.lastSequence >= requestedBeforeSequence) ||
    (older.nextBeforeSequence !== null &&
      older.nextBeforeSequence >= requestedBeforeSequence)
  ) {
    throw new Error("Coordination inbox cursor did not move backwards.");
  }
  return mergedSnapshot(
    older,
    mergeCoordinationMessages(current.messages, older.messages, false),
    older.nextBeforeSequence,
  );
}
