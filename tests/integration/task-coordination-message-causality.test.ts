import { describe, expect, it } from "vitest";

import {
  validateTaskCoordinationMessageCausality,
  type TaskCoordinationMessage,
} from "../../packages/control-plane-contract/src/index.js";
import {
  COORDINATION_TEST_TIMESTAMPS,
  coordinationMessage,
} from "../../apps/desktop/test/task-coordination-test-fixture.js";

describe("Task coordination message causal contract", () => {
  it("accepts complete terminal and old-principal history", () => {
    const acknowledged = coordinationMessage("recipient-task", "acknowledged");
    const historical: TaskCoordinationMessage = {
      ...acknowledged,
      expiresAt: COORDINATION_TEST_TIMESTAMPS.expired,
      expiredAt: COORDINATION_TEST_TIMESTAMPS.expired,
      recipient: {
        ...acknowledged.recipient,
        taskStatus: "failed",
        ownershipCurrent: false,
        principalCurrent: false,
      },
    };

    expect(() =>
      validateTaskCoordinationMessageCausality(
        historical,
        COORDINATION_TEST_TIMESTAMPS.generated,
      ),
    ).not.toThrow();

    const repliedAfterExpiry = coordinationMessage(
      "recipient-task",
      "replied",
      {
        expiresAt: COORDINATION_TEST_TIMESTAMPS.expired,
        expiredAt: COORDINATION_TEST_TIMESTAMPS.expired,
        repliedAt: "2026-08-30T00:00:55.000Z",
      },
    );
    expect(() =>
      validateTaskCoordinationMessageCausality(
        repliedAfterExpiry,
        COORDINATION_TEST_TIMESTAMPS.generated,
      ),
    ).not.toThrow();
  });

  it("fails closed when state, receipts or delivered identity disagree", () => {
    const delivered = coordinationMessage("recipient-task", "delivered");
    const malformed: readonly TaskCoordinationMessage[] = [
      { ...delivered, deliveryState: "acknowledged" },
      {
        ...delivered,
        recipient: {
          ...delivered.recipient,
          deliveredAgentId: null,
        },
      },
      {
        ...coordinationMessage("recipient-task", "read"),
        readAt: "2026-08-30T00:00:05.000Z",
      },
      {
        ...coordinationMessage("recipient-task", "queued"),
        recipient: delivered.recipient,
      },
    ];

    for (const message of malformed) {
      expect(() =>
        validateTaskCoordinationMessageCausality(
          message,
          COORDINATION_TEST_TIMESTAMPS.generated,
        ),
      ).toThrow("inconsistent causal delivery history");
    }
  });
  it("keeps attachment identity scoped to the sender Task without granting the recipient", () => {
    const message = coordinationMessage("recipient-task", "queued");
    const reference: NonNullable<TaskCoordinationMessage["attachments"]>[number] = {
      id: "44f0b0dd-7cb3-44ac-9455-83867a8c9a4d", taskId: message.sender.taskId,
      name: "evidence.png", path: "C:\\workspace\\evidence.png", source: "file",
      scope: "workspace", mediaType: "image/png", sizeBytes: 12,
      modifiedAt: COORDINATION_TEST_TIMESTAMPS.created,
    };
    const validate = (attachments: unknown) => validateTaskCoordinationMessageCausality(
      { ...message, attachments } as TaskCoordinationMessage, COORDINATION_TEST_TIMESTAMPS.generated,
    );
    for (const attachments of [undefined, [], [reference]]) expect(() => validate(attachments)).not.toThrow();
    for (const attachments of [
      null, {}, [null], [{ ...reference, taskId: message.recipient.taskId }],
      [{ ...reference, scope: "single-file" }], [reference, reference],
      Array.from({ length: 9 }, (_, index) => ({ ...reference, id: String(index) })),
    ]) {
      expect(() => validate(attachments)).toThrow("inconsistent causal delivery history");
    }
  });

});
