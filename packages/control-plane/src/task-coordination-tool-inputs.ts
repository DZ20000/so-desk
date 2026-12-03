import { z } from "zod";

export const identifier = z.string().min(1).max(128);
const content = z.string().min(1).max(8_000);
export const sequence = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const messageLimit = z.number().int().min(1).max(100).optional();
const coordinationKind = z.enum([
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
const expiresAt = z
  .string()
  .min(1)
  .max(64)
  .refine(
    (value) => Number.isFinite(Date.parse(value)),
    "Expiry must be an ISO date-time.",
  )
  .nullable()
  .optional();

export function sourceProperties(): Readonly<
  Record<string, Readonly<Record<string, unknown>>>
> {
  return {
    sourceTaskId: { type: "string", minLength: 1, maxLength: 128 },
    sourceSessionId: { type: "string", minLength: 1, maxLength: 128 },
    sourceAgentId: { type: "string", minLength: 1, maxLength: 128 },
  };
}

export function messageProperties(): Readonly<
  Record<string, Readonly<Record<string, unknown>>>
> {
  return {
    kind: {
      type: "string",
      enum: [
        "message",
        "question",
        "request",
        "handoff",
        "decision",
        "notice",
        "freeze",
        "release-request",
        "release-result",
      ],
    },
    content: { type: "string", minLength: 1, maxLength: 8_000 },
    attachmentIds: { type: "array", maxItems: 8, uniqueItems: true,
      items: { type: "string", format: "uuid" },
      description: "Existing published workspace attachment IDs from the source Task. Both Tasks must share the principal and authorized project scope. No new path or grant is accepted." },
    deliveryMode: { type: "string", enum: ["pull", "piggyback"], default: "pull", description: "Opt in to advisory delivery alongside tools on the recipient Task's exact bound transport; pull remains the default." },
    requiresAcknowledgement: { type: "boolean" },
    expiresAt: {
      type: ["string", "null"],
      minLength: 1,
      maxLength: 64,
      format: "date-time",
    },
    idempotencyKey: { type: "string", minLength: 1, maxLength: 128 },
  };
}

export function sourceValidation() {
  return {
    sourceTaskId: identifier,
    sourceSessionId: identifier,
    sourceAgentId: identifier,
  };
}

export function messageValidation() {
  return {
    kind: coordinationKind.optional(),
    deliveryMode: z.enum(["pull", "piggyback"]).optional(),
    attachmentIds: z.array(z.string().uuid()).max(8).optional(),
    content,
    requiresAcknowledgement: z.boolean().optional(),
    expiresAt,
    idempotencyKey: identifier,
  };
}
