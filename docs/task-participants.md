# Contributors on one Task

A Task keeps one owner and its existing owner/CAS controls. A contributor has an explicit, revocable grant to that Task, bound to the authenticated principal, the actual MCP transport session, an immutable Agent ID/name, and the current owner epoch. This grant does not authorize a filesystem directory, a run, another Task, or Task-wide status/progress changes.

## Join and assign work

1. The joining Agent calls `tasks.participants.request` with the known `taskId`, its distinct `agentId` and `agentName`, and an optional proposed `assignment`. The server takes principal and transport identity from the authenticated executor. A pending request returns only the requester's own record; it gives no access to the Task's title, messages or unread counts.
2. The owner reads `tasks.participants.list`. The owner can inspect each request's exact principal/session, its revision, and the current `ownerEpoch`.
3. From its live owner transport, the owner calls `tasks.participants.manage` with `action: "approve"`, `participantId`, `expectedRevision`, `expectedOwnerEpoch`, its owner `agentId`, and an optional assignment. Stale identity/ownership/revision is rejected.
4. The owner can change only that member's assignment with `action: "assign"`, or withdraw the grant with `action: "revoke"`. Each action leaves an audit message on the original Task.

A contributor uses the existing `tasks.get`, `tasks.messages.list`, `tasks.attachments.read` / `tasks.attachments.read_image`, and `tasks.message.send`. Reads resolve the exact granted Task; currently merged source history and attachment references are included only through that root's current authorized merge relationships. Direct access to an original source or an unrelated Task is still denied. Restoring a merged source removes that root's access immediately.

Messages persist the contributor's verified Agent ID and name. A contributor cannot supply the owner's or another member's identity, publish a system message or stage summary, or change owner-controlled Task fields. Revocation does not rewrite already published messages or attachments.

## Personal progress and acknowledgement

`tasks.participants.check_in` records the member's own `workStatus` (`assigned`, `working`, `blocked`, `done`). These are member reports, not evidence of actual execution. The details inspector labels them accordingly and displays each member's recorded assignment.

Its optional `acknowledgeThroughSequence` applies only to user messages in the root Task's own sequence space. It never updates the owner's/global ACK or the separate coordination inbox. Use a task-only message page for this personal ACK; merged-source sequence numbers are not interchangeable.

The original coordination delivery and ACK APIs remain separate. Text containing an `@` is not by itself a delivery receipt.

## End of a grant

A grant requires a live existing session lease. Closing the actual MCP transport session, owner revocation, expiry, archiving the Task, or any owner change removes access. A later owner change back to the old Agent does not revive the old owner epoch. Reconnecting with a new transport requires a new approved request. Merely closing a client-side HTTP/SSE connection is not equivalent to the protocol's authenticated session termination.

No existing Task/message ownership is migrated. Existing owner-only clients continue to use the original owner path. Contributor records and owner epochs are additional tables; the same session lease store supplies liveness, rather than a second heartbeat system.

## Verification

`tests/integration/task-participants.test.ts` exercises real authenticated HTTP MCP clients with separate principals and transport sessions, signed PNG/choice replies, personal ACK isolation, owner/identity spoofing rejection, merged-source access/restore, formal session termination, revocation and owner epochs. The task inspector integration test uses the real Registry and confirms that revocation removes the current roster member without changing the original signed message or owner progress.
