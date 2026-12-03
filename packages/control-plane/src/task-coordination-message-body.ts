import { normalizeCoordinationAttachmentIds } from "./task-coordination-attachments.js";
import { createHash } from "node:crypto";

import {
  TASK_COORDINATION_KINDS,
  type SendTaskCoordinationMessageInput,
  type TaskCoordinationDeliveryMode,
  type TaskCoordinationKind,
} from "@sovereign/control-plane-contract";
import { RuntimeError } from "@sovereign/runtime-core";

export const MAX_CONTENT_LENGTH = 8_000;
export const MAX_MESSAGE_TTL_MS = 30 * 24 * 60 * 60 * 1_000;
export const COORDINATION_KINDS = new Set<string>(TASK_COORDINATION_KINDS);
export const UNSAFE_CONTENT_CONTROL_PATTERN =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

export function invalid(message: string): never {
  throw new RuntimeError("INVALID_INPUT", message, 400);
}

export function requiredContent(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > MAX_CONTENT_LENGTH ||
    UNSAFE_CONTENT_CONTROL_PATTERN.test(value)
  ) {
    return invalid(
      `Coordination message content must contain 1-${MAX_CONTENT_LENGTH} safe characters.`,
    );
  }
  return value;
}

export function requiredKind(value: unknown): TaskCoordinationKind {
  if (value === undefined) return "message";
  if (typeof value !== "string" || !COORDINATION_KINDS.has(value)) {
    return invalid("Coordination message kind is unsupported.");
  }
  return value as TaskCoordinationKind;
}

export function isoTimestamp(value: string | undefined): string {
  const timestamp = value ?? new Date().toISOString();
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) {
    return invalid("Coordination message timestamp is invalid.");
  }
  return new Date(parsed).toISOString();
}

export function normalizeExpiry(
  value: string | null | undefined,
): string | null {
  if (value === undefined || value === null) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed))
    return invalid("Coordination expiry is invalid.");
  return new Date(parsed).toISOString();
}

export function optionalExpiry(
  value: string | null | undefined,
  createdAt: string,
): string | null {
  const normalized = normalizeExpiry(value);
  if (normalized === null) return null;
  const parsed = Date.parse(normalized);
  const created = Date.parse(createdAt);
  if (parsed <= created) {
    return invalid("Coordination expiry must be later than message creation.");
  }
  if (parsed - created > MAX_MESSAGE_TTL_MS) {
    return invalid("Coordination expiry may not exceed 30 days.");
  }
  return normalized;
}

export function normalizeMessageBody(
  input: Pick<
    SendTaskCoordinationMessageInput,
    "kind" | "content" | "requiresAcknowledgement" | "expiresAt" | "deliveryMode" | "attachmentIds"
  >,
) {
  const kind = requiredKind(input.kind);
  const deliveryMode = normalizeDeliveryMode(input.deliveryMode);
  const attachmentIds = normalizeCoordinationAttachmentIds(input.attachmentIds);
  return {
    kind,
    content: requiredContent(input.content),
    requiresAcknowledgement: input.requiresAcknowledgement ?? kind !== "notice",
    expiresAt: normalizeExpiry(input.expiresAt),
    // Omitting pull preserves pre-feature persisted idempotency hashes exactly.
    ...(deliveryMode === "piggyback" ? { deliveryMode } : {}),
    // Empty attachments preserve every pre-feature persisted request hash.
    ...(attachmentIds.length === 0 ? {} : { attachmentIds }),
  };
}

export function messageRequestHash(
  senderTaskId: string,
  recipientTaskId: string,
  body: ReturnType<typeof normalizeMessageBody>,
  replyToMessageId: string | null,
  expectedRecipientAgentId?: string,
): string {
  return requestHash({
    senderTaskId,
    recipientTaskId,
    ...body,
    replyToMessageId,
    // Task-addressed requests retain their original persisted hash byte for byte.
    ...(expectedRecipientAgentId === undefined ? {} : { expectedRecipientAgentId }),
  });
}

export function requestHash(value: Readonly<Record<string, unknown>>): string {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

export function normalizeDeliveryMode(value: unknown): TaskCoordinationDeliveryMode {
  if (value === undefined || value === "pull") return "pull";
  if (value === "piggyback") return "piggyback";
  return invalid("Coordination delivery mode is unsupported.");
}
