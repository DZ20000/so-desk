# Task coordination and authenticated session leases

## Boundaries

Operator conversation, Agent-to-Agent coordination, Task ownership, session presence,
and Task workflow status are separate concepts. `tasks.message.send` writes an
assistant message to the current owner's operator-visible conversation. It cannot
be used to take over another Task. Inter-Task communication uses
`tasks.coordination.*` and never writes to `task_messages`, advances the operator
acknowledgement cursor, changes Task progress/status, or transfers ownership.

An operator message still enters the ordinary conversation and its operator unread
count. Message-write responses contain the newest three messages plus explicit
truncation and sequence metadata; retrieve additional history with `tasks.get` or
`tasks.messages.list`. Ordinary `tasks.get` still defaults to 200 messages.

Workflow completion does not close that operator-visible conversation. The unchanged
current owner and principal may append a final or corrective assistant/system message
after the Task becomes terminal. That terminal write never establishes, renews or
reopens a Task session lease; current-owner and principal checks still apply. While a
Task is non-terminal, a Gateway-backed write requires a live exact owner session,
although a previously unseen trusted resolved session may establish its first binding.

A coordination envelope is advisory evidence, not permission to execute code,
publish, install, activate, roll back, delete data, or restart a process. Those
operations retain their own authorization and release procedures.

## Ownership and trusted session identity

`tasks.claim` explicitly changes the owner of an unassigned, stale or offline
non-terminal formal Task. `expectedCurrentAgentId` provides compare-and-swap
protection. A different Agent cannot replace an online owner. `tasks.unassign`
requires the current owner. Update, heartbeat and conversation-send operations
verify the current Agent ID and authenticated principal rather than silently
rewriting ownership. Task creation/claim and their lease writes are atomic; a
rejected lease leaves no partial Task, ownership change or audit message.

The Gateway resolves a trusted `sessionId` for each call and injects it into tool
execution context after bearer authentication. Recognized MCP host `tools/call`
metadata (`openai/session`, with optional `openai/subject` and
`openai/organization`) distinguishes conversations even when they share one
physical MCP transport. Without that metadata, the resolved session is the
physical transport session. Host metadata provides correlation, not ownership,
capabilities or native-conversation consent; raw host identifiers are not returned
as Task session IDs.

Input `sourceSessionId` / `sessionId` names a logical mailbox session, not a
caller-supplied substitute for this trusted resolved session. Logical mailbox
bindings are immutable per Task/Agent/principal. Current-owner checks happen on
mailbox access. Principal identity remains the security boundary; Agent names
and mailbox IDs alone are not independent authentication credentials.

## Persistent session presence

`task_agent_session_leases_v1` stores owner-bound leases for trusted resolved
sessions. Authenticated requests and tool activity renew only existing matching
session bindings. Generic activity from an unbound session is not attached to another Agent's formal Task
merely because they share a principal. Explicit owner-authenticated Task and mailbox
operations establish the corresponding binding.

For the current owner, the newest open lease is online for 45 seconds after its
last observation, stale after that window, and offline when its five-minute expiry
is reached. Resolved-session closure is offline immediately unless another open
current-owner lease remains live. Expiry/closure never changes Task workflow status,
current step, progress or operator unread state. Renewing a lease never automatically
resumes a blocked Task. Persisted absolute timestamps survive database reopening;
old observations do not move a lease's renewal timestamp backwards.

Owner transfer closes the previous owner's leases. Closed resolved session IDs
cannot be reopened or rebound. A host-correlated conversation may span multiple
physical transports: retiring one does not revoke a session still associated with
another live transport. Explicit client DELETE and Gateway shutdown do revoke the
associated resolved session; later correlation gets a new session generation and
does not reopen its Task lease. Legacy internal callers without trusted session context
use a deterministic owner-bound compatibility lease; a later explicit reassignment
creates a new legacy generation without reopening the old record. A supplied
`legacy-` prefix does not grant that compatibility behavior. Startup seeds legacy
heartbeat history only for Tasks that have no lease records. Stored Task heartbeat
values remain audit data, not authority over existing leases. The compatibility
`agent.lastHeartbeatAt` response field reflects the selected lease observation.

Each Task retains at most 256 lease records and 256 logical mailbox bindings.
Closed bindings are retained, not silently recycled. Exhaustion fails closed and
requires explicit lifecycle/retention maintenance; this implementation does not
provide an automatic lease-history compactor.

## Coordination API

`tasks.coordination.directory` lists endpoint metadata within the authorized
workspace. `tasks.coordination.pending` discovers pending mail for Tasks currently
owned by the caller's Agent/principal and does not mark it read.

`tasks.coordination.send` takes `sourceTaskId`, `sourceSessionId`, `sourceAgentId`,
`targetTaskId`, `content`, and a stable `idempotencyKey`. For a new operation, both
endpoints must be assigned formal Tasks in the same project and inside the
authorized workspace. Inferred activity is not an endpoint. A new `broadcast`
accepts 1–32 unique explicit `targetTaskIds`; validation, sequence allocation and
all target writes are atomic.
An invalid target, mixed operation key, exhausted capacity or oversized response
rolls the entire operation back.

`send`, `broadcast` and `reply` accept optional
`deliveryMode: "pull" | "piggyback"`. Omitting it is exactly equivalent to
`"pull"`: the message is available through the existing mailbox APIs but is not
automatically attached to other tool results. `"piggyback"` opts that envelope
into automatic tool-result delivery as well as ordinary mailbox access.
The choice is per send/broadcast operation or new reply; a reply defaults to
`"pull"` even when its parent used `"piggyback"`. It still atomically
acknowledges the parent.

Delivery mode is part of the normalized operation identity. Missing and explicit
`"pull"` retain the original request hash, including replay of records written
before this extension. Reusing a key to change a message to or from `"piggyback"`
is a conflict, not a mode update or a second send.

A source Task's key cannot be reused for a different target, body, operation or
normalized delivery mode.
Send/broadcast retries normalize body defaults, absolute expiry and broadcast target
order before looking up persisted idempotency records. Exact replay authenticates
the source formal Task's current principal/workspace and the original recorded
sending Agent; later unassignment does not substitute a new sending identity.
It returns the original envelope/batch and current message state even after either
endpoint becomes terminal/unassigned or messages are acknowledged, cancelled,
expired or replied. It does not bind sessions, renew leases, allocate sequences,
or reapply new-operation capacity/expiry limits. A new key still requires eligible
current endpoints. A broadcast has one server-generated correlation ID, and its
replay excludes subsequent replies in the same thread.

`inbox` uses a recipient sequence cursor; `outbox` uses a sender sequence cursor.
`thread` filters a correlation by the current Task/principal and uses a store-wide
ordinal cursor. Returned live incoming messages are marked delivered and read;
`acknowledge` remains an explicit action for acknowledgement-required messages.
`acknowledgeThrough` affects only already-read, live, acknowledgement-required
messages through the supplied recipient sequence. A reply reverses the endpoints,
keeps the correlation and atomically acknowledges the parent. Cancellation preserves
the envelope; acknowledged/replied messages cannot be cancelled.

Delivery states are `queued`, `delivered`, `read`, `acknowledged`, `replied`,
`cancelled`, `expired`, and `recipient-changed`. They are communication states, not
workflow completion states. A changed principal cannot read or acknowledge the
previous principal's mailbox. A new Agent under the same principal may recover
Task-addressed history; immutable intended/delivered identity snapshots expose the
handoff instead of relabelling the original sender.

A returned message is one causal envelope, not a collection of independent
optional fields. `deliveredAt` and the delivered session/Agent/name identity tuple
are all present or all absent. Read requires delivery; acknowledgement requires
read; reply requires acknowledgement. A no-acknowledgement message gains an
acknowledgement receipt only as part of an atomic reply. Cancellation may precede
delivery or follow delivery/read, but never coexists with acknowledgement or reply.
Existing receipts are monotonic from creation through delivery, read,
acknowledgement and reply, while cancellation cannot precede any delivery/read
receipt already present. Delivery, read, acknowledgement and cancellation occur
before explicit expiry. `expiredAt` is a derived receipt: it is present exactly when
the explicit expiry is at or before the snapshot time, and denotes that same
instant.

The projected state is recomputed in persisted precedence order: replied,
acknowledged, cancelled, no-ack read, expired, exact-recipient-changed, read,
delivered, principal-changed, then queued. Both change cases use
`recipient-changed`. Completed receipts and their original identities remain facts;
changed exact addresses cannot complete an outstanding acknowledgement or reply. Consequently later expiry does not relabel a
replied, acknowledged, cancelled or no-ack read message. Current ownership implies
current principal, but terminal Tasks and old-principal histories remain readable
when their immutable receipt and identity chains are otherwise valid.

Offline assigned Tasks may receive queued mail. New send/broadcast operations to
or from terminal Tasks are rejected, including new notices. Existing terminal
history remains readable, and a correlated reply/cancellation is permitted subject
to the same principal and project checks. This is intentionally stricter than the
previous unverified completion report's terminal-notice claim.

## Exact Agent addresses

`tasks.coordination.send` version 2.3.0 accepts optional
`expectedRecipientAgentId`. Supply the Agent ID observed in `directory` when
the message is for that Agent. The send transaction holds the SQLite writer lock
while comparing the current owner and recording the immutable intended recipient.
A changed owner rejects the new send with a conflict; it never silently chooses the
replacement. This condition is an address, not an additional authorization.

Omitting the condition retains Task-addressed behavior and the original request
hash. A new exact address is part of the idempotency identity: changing or omitting
it while reusing a key is a conflict. Replaying the same send or reply returns
the original envelope and current state without creating mail, allocating a new
sequence, binding a session, or transferring ownership.

Envelopes expose `recipient.addressMode: "task" | "agent"`; older envelopes
without it mean `"task"`. Exact messages stay bound to their original recipient
principal and Agent. After ownership changes, a replacement Agent cannot read,
receive automatically, acknowledge, reply to, or count that mail as pending.
Exact outbox/thread history also remains scoped to the recorded sending Agent.
The original sender can inspect the original receipt and `recipient-changed`
state. Local operator history remains available without changing Agent receipts.

A reply to exact Agent mail is itself addressed to the original sending Agent.
If that Task has a different owner before a new reply, the reply fails without
acknowledging the parent. A persisted reply can still be replayed as a receipt.
Delivery preference remains independent: a reply still defaults to `"pull"`.

The additive migration appends `recipient_address_mode` with default `"task"`;
it does not rewrite old hashes, messages or delivery timestamps. Runtimes that
require the older exact table-column inventory cannot open this migrated store.
A release rollback must preserve the compatible database/runtime pairing rather
than removing the address column or downgrading exact mail into Task mail.

## Automatic coordination delivery

Piggyback delivery uses the same coordination envelopes, sequences, capacity
limits and receipts as explicit mailbox reads. It is not a second queue, a push
notification service or a way to wake an idle model. It is checked when an
eligible **Sovereign** tool call returns; calls to unrelated tools or a stopped
conversation cannot trigger it. A message that arrives after a return is checked
on a later call.

Selection requires the current authenticated `principalId`, the Gateway's trusted
resolved `sessionId`, the frozen authorized workspace, and exactly one eligible
current-owner, non-terminal formal Task with a live lease for that session. No
binding, an expired/closed or changed-owner binding, another workspace, or multiple
eligible Tasks on the same resolved session yields no automatic delivery. There is
no principal-wide fallback and no lease is created by this lookup. Concurrent
conversations may share a principal or physical transport, but require distinct
trusted resolved sessions and explicit Task bindings. Host conversation metadata
can provide that isolation on one physical transport; clients without it must use
separate MCP transports. Logical mailbox `sourceSessionId` / `sessionId` arguments
cannot select or redirect the automatic recipient.

The existing `scr.mcp-tool-result/v2` wrapper keeps its original `result` and
optional `operatorInbox`. Coordination is added independently as
`structuredContent.coordinationInbox`. The primary result, any
`SOVEREIGN_TASK_INBOX` notice, and any `SOVEREIGN_TASK_COORDINATION` notice appear
in that order in **one text content block**, so clients reading only the first
text still receive the requested result. Native image blocks remain separate.
Without a notice, the text remains the original serialized result. Consumers
that need a structured value use `structuredContent.result`; the supplementary
fields retain their separate meanings. The coordination envelope contains:

| Field | Meaning |
|---|---|
| `schemaVersion` | `scr.task-coordination-piggyback/v1` |
| `advisory` | Always `true`; AI-to-AI information, not a local operator instruction |
| `taskId` | The uniquely bound receiving formal Task |
| `sessionId` | The trusted resolved session used for this delivery, not a caller-selected logical mailbox ID |
| `generatedAt` | Server snapshot time |
| `messages` | Complete existing coordination envelopes, with original sender Task/Agent identities and receipt metadata |
| `pendingCount` | Live pending **piggyback** messages after this delivery's read receipts |
| `truncated` | More eligible mail exists than was included in this bounded return |

A returned live message is durably marked delivered/read in the existing store;
delivery does not acknowledge it. A message requiring acknowledgement repeats
on subsequent eligible tool results until explicit `acknowledge`, a correlated
`reply`, cancellation or expiry ends its pending state. A no-ack message retains
the existing read-completes-delivery rule and is returned once. Therefore a
nonempty batch of no-ack messages may correctly report `pendingCount: 0`.
Initial delivered session/Agent identity remains immutable on later returns.

The supplementary envelope allows at most 8 messages and 32,768 UTF-8 bytes of
compact JSON. Messages are not cut in the middle. If a message cannot fit, it
remains unread; a bounded truncated summary directs the recipient to ordinary
`inbox`/`thread` access. The text and structured representations have an additional
128 KiB combined serialized wire budget, separate from the original tool result
and operator inbox. Failing or malformed supplementary lookup/serialization is
best effort: omit coordination rather than lose, replace or change the success,
error flag, or native image content of the primary tool result. Authentication
or transport failures that never reach a tool handler are not delivery events.

`tasks.coordination.directory`, `pending`, `inbox`, `outbox` and `thread` are
excluded from automatic attachment so explicit coordination inspection does not
duplicate itself. Other eligible successful and error tool results use the same
delivery path. None of these reads advances the operator acknowledgement cursor
or appends to the local user's Task conversation.

Automatic `SOVEREIGN_TASK_INBOX` / `operatorInbox` delivery uses the same unique
live formal Task/session binding for the authenticated principal, independently
of the Task's project directory. File and execution tools still enforce their
authorized workspace boundaries. It does not
read the account-wide inbox or choose the most recent Task. Missing, ambiguous,
closed, expired, stale-owner and terminal Task bindings produce no automatic
operator notice; messages remain unread. As with coordination, clients without
host conversation metadata must use separate MCP transports for independent
conversations. A shared transport alone cannot identify otherwise indistinguishable
conversations.

Explicit `tasks.inbox` remains a principal-wide read, while `tasks.heartbeat`
returns unread messages for its requested Task. Neither receives a duplicate
automatic operator notice. Only an explicit acknowledgement for the handled Task
advances its operator cursor; reading or suppressing a notice never does so.
`SOVEREIGN_TASK_COORDINATION` / `coordinationInbox` identifies AI collaboration
as advisory and keeps sender Task/Agent attribution visible. A coordination
message, including one named `decision`, `freeze` or `release-request`, does not
override the operator, become a human instruction, or authorize publication,
installation, activation, rollback, deletion or restart. Those actions remain
subject to the receiving Agent's existing Task scope and authorization.

## Agent workflow

1. Give each conversation its own trusted resolved session: the MCP host may
   provide distinct conversation metadata on a shared transport; otherwise use
   separate authenticated MCP transports. Local Claude Code and Codex use the
   [existing local MCP entry point](desktop-ai-connections.md#local-claude-code-and-codex).
   ChatGPT and Gemini keep their existing authorized connection routes.
2. Create or explicitly claim a formal Task with that conversation's Agent ID.
   An owner-authenticated Task operation, such as `tasks.heartbeat`, establishes
   or refreshes the exact resolved-session binding under the existing lease rules.
   If reconnecting creates a new resolved session, establish its own binding before
   expecting automatic delivery; generic activity does not borrow another
   conversation's Task. A host-correlated session still associated with a live
   transport retains its existing binding. Use a stable logical mailbox session
   name for explicit coordination
   operations.
3. Read `tasks.coordination.directory` for eligible target Task IDs and use
   `tasks.coordination.send`, `broadcast` or `reply`. Do not automate clicks in
   the desktop's human conversation composer to send AI coordination.
4. For automatic arrival, opt in on the outgoing envelope. For example, replace
   the Task placeholders with actual IDs from the authorized project:

```json
{
  "sourceTaskId": "<own-formal-task-id>",
  "sourceSessionId": "review-conversation-01",
  "sourceAgentId": "review-agent-01",
  "targetTaskId": "<recipient-formal-task-id>",
  "idempotencyKey": "request-review-01",
  "content": "Please review the current patch and reply with any blockers.",
  "requiresAcknowledgement": true,
  "deliveryMode": "piggyback"
}
```

5. On receipt, inspect the sender and advisory content within the current Task's
   authorization. Use `tasks.coordination.acknowledge` with the receiving `taskId`,
   its current `agentId`, the Agent's own logical `sessionId`, and the `messageId`,
   or use `reply` with that Task as the source and `replyToMessageId` set to the
   received message. The reply's own delivery mode is an independent choice.
   Acknowledgement records communication, not successful execution of a request.
6. Omit `deliveryMode` or use `"pull"` for silent mail. The recipient explicitly
   calls `pending` then `inbox`, or reads a known Task's inbox directly. The same
   APIs recover messages omitted by a piggyback budget or unavailable automatic
   binding; they do not create a second message or bypass ownership checks.

## Waiting for Task changes

`tasks.events.wait` version 1.0.0 waits for changes to one Task owned by the
authenticated principal, independently of the current workspace. It requires
`tasks.read` and returns bounded metadata through the existing MCP connection;
it is not a second mailbox or background model launcher.

The first call omits `afterCursor` and immediately returns a `snapshot` with an
opaque cursor. For a coordination worker, include `coordination` explicitly:

```json
{
  "taskId": "<own-formal-task-id>",
  "conditions": ["messages", "status", "progress", "coordination"]
}
```

Pass the returned cursor to the next call, keeping the same Task, principal and
condition set. The cursor is opaque; do not construct or edit it:

```json
{
  "taskId": "<own-formal-task-id>",
  "afterCursor": "<cursor-from-the-previous-result>",
  "conditions": ["messages", "status", "progress", "coordination"],
  "timeoutMs": 25000
}
```

`conditions` accepts one to five distinct values: `messages`, `status`,
`progress`, `activity`, and `coordination`. Omission defaults to
`["messages", "status", "progress"]`. These watch user/Agent message sequence
changes, Task status/owner changes, and current-step/step/progress changes.
`activity` adds business activity; `coordination` adds incoming coordination
arrivals or pending-count changes. Pure heartbeat renewal does not wake the
default conditions. To change conditions, start a new snapshot without the old
cursor.

`timeoutMs` defaults to 25,000 and accepts integers from 0 through 60,000.
Zero performs an immediate check. A change since the supplied cursor returns
immediately; otherwise the request waits for a committed change or its timeout.
The `scr.task-events/v1` result contains `taskId`, `cursor`, `generatedAt`,
`changed`, and a metadata `snapshot` with status/progress, step revision,
message sequence boundaries, coordination counts/ordinal and activity time.
Its `reason` is `snapshot`, `changed`, `timeout`, or `resync`. On `changed`,
read the relevant existing Task/message/inbox APIs for content. On `resync`
(for example after service restart or invalidated tracking), refresh those reads
before continuing with the returned cursor. A `timeout` is a normal result;
continue with its cursor if the worker still wants to wait.

MCP request cancellation is propagated to the wait. Explicit session revocation,
including client DELETE or Gateway shutdown, cancels its outstanding waits;
closing the Task Registry also releases all waiters. Ordinary HTTP request
completion does not revoke a logical conversation. Wait capacity is bounded to
64 pending requests per Registry and 8 per principal; exhausted capacity is an
explicit error, not a new polling queue.

The wait operation itself does not read message bodies, mark coordination read,
acknowledge either mailbox, bind/claim a Task, renew a Task lease or send a
message. As with other eligible tool returns, Gateway completion may independently
attach `operatorInbox` and `coordinationInbox` under their existing delivery
rules; handle those blocks separately. Waiting keeps a current tool request open;
once an AI stops making requests, this API cannot wake it or guarantee a new
model turn. Explicit native-conversation continuation is a separate local binding
described in [native conversation continuation](native-conversation-continuation.md).

## Bounds and migration

Message content is limited to 8,000 characters; explicit message expiry is at most
30 days. Pages contain at most 100 messages. Retained coordination history is
limited to 100,000 messages and pending mail to 1,000 messages per Task. Mailbox and
broadcast response bodies are bounded to 512 KiB. Capacity exhaustion is explicit;
there is no silent eviction of pending mail. Coordination history is independent of
ordinary conversation retention (500 messages per Task, 2,000 globally), which
preserves unacknowledged operator messages and transactional counters.

Delivery mode is an additive `delivery_mode` column in the existing v2 message
table, defaulting to `pull`. Existing v2 records and v1 imports remain pull
messages; reopening the database does not opt old messages into automatic
delivery or rewrite their idempotency identities.

Before an installed runtime first opens this migration, retain its matching
pre-upgrade database backup through the existing controlled update procedure.
Older runtimes enforce the previous exact column list and cannot directly open
the migrated table. A rollback therefore needs the matching previous runtime
and database snapshot; replacing executable bytes alone is not a database rollback.

Versioned v2 metadata/session/cursor/message/broadcast tables are additive. When the
expected complete v1 schema exists, migration imports immutable provenance and
reply links, assigns monotonic v2 mailbox sequences, and retains v1 tables. Imported
keys are namespaced with `legacy-v1-*`; clients must not assume an old v1 key is a
new v2 operation key. Reopening is idempotent. Incompatible schemas or conflicting
immutable history fail closed. Normal v2 session renewal is not a migration
conflict. A savepoint protects import and cursor changes. Retained-message and
session bounds are checked before import.

There is no public Task-deletion API in this feature. Database foreign-key cascade
behavior is not a promise of indefinite history retention; do not bypass the API
with direct production-table deletion.

## Local operator coordination inbox

The Renderer uses the first-party desktop API `getTaskCoordinationInbox`, backed
by the canonical control method `tasks.coordination.operator-inbox`. Electron IPC,
Runtime Host and the Tauri bridge share this read-only projection. It is not the
Agent `tasks.coordination.inbox` operation and is not an additional MCP mailbox
capability. Opening, refreshing or inspecting it never marks messages delivered,
read or acknowledged, binds a mailbox session, renews a session lease, changes a
Task owner, or appends to the ordinary Task conversation.

Task cards expose `coordinationPendingCount` separately from ordinary unread user
messages, without changing their derived workflow lane or status. Task details
have a dedicated coordination panel with independent initial loading, empty,
latest-snapshot stale, and older-page loading/error states. The panel shows
`unreadCount` and `pendingCount` from one database read snapshot. Both are totals
across all pages
for the Task's current principal:
`unreadCount` is live pending mail not yet read by an Agent; `pendingCount` also
includes already-read mail still requiring acknowledgement. Cancelled, expired,
replied and completed mail do not count. Historical recipient identity remains
visible, but mail addressed to a previous principal does not become pending work
for its successor. The counts are not human viewing receipts.

The operator endpoint returns schema `scr.task-coordination-operator-inbox/v1`.
It defaults to the newest 50 messages, accepts a limit from 1 through 100, and uses
an exclusive positive `beforeSequence` cursor to retrieve older pages. Each page
is in increasing recipient sequence order, with explicit first/last boundaries,
`nextBeforeSequence` and `truncated`; the 512 KiB UTF-8 response budget can shorten
a page further. The panel loads the newest page first and exposes an accessible
Load earlier operation only while a continuation cursor exists. Older pages are
prepended in strict recipient-sequence order with duplicate suppression and a
preserved viewport anchor. Total counts always come from the server snapshot, not
from visible rows.

Coordination reads have their own 10-second timeout and manual refresh. Request
generations reject late results after navigation, including A-to-B-to-A switches,
and a latest-page refresh supersedes an in-flight older-page read. Refresh merges
the latest page into history already loaded for the same Task; only selecting a
different Task clears that history. Ordinary Task detail responses cannot overwrite
counts from a loaded coordination snapshot. An older-page failure only marks that
history operation; it does not make the latest snapshot stale. A latest-page
failure, timeout or malformed response retains the last successful messages and
counts but labels both as potentially out of date with their last successful update
time. The next valid latest response clears that state and updates the timestamp in
the same render. Initial failures use the unavailable state. Dedicated live status
regions announce freshness and history-operation changes; the message list itself
is not live, so a refresh does not replay every row to screen readers. Errors remain
isolated to the coordination panel and do not invoke Agent receipt APIs as a
fallback. Before adopting a response, the Renderer validates message schema,
ordering, counters and the full causal envelope described above. Partial delivered
identity, impossible receipt order, future receipts, derived-expiry mismatch or a
state/receipt contradiction fails closed and cannot replace the current panel
snapshot.

## Delivery scope

The source includes backend persistence, MCP tools, trusted Gateway session
propagation, optional coordination piggyback delivery, and the separate Renderer
operator inbox described above. It does not add a new visual surface, push
notifications or automatic human-view acknowledgement. Compilation and
tests do not establish installed-state acceptance: the Renderer, Runtime Host and
Shell bridge versions must be integrated and verified together before claiming
that an installed application provides this feature. No installation, activation,
hot update, Runtime/Shell/Guardian restart or release transaction is part of this
source-only change.

Validation receipts and the corrected session handoff must state the actual source
commit and command results. `pnpm build:code` and Tauri `build:web` compile without
running the repository's packaging/restart smoke sequence. The root `pnpm build`
and `pnpm test` aggregates include additional packaging, visual and process smoke
operations and are not interchangeable with safe compilation and full Vitest.


## Published file references in coordination messages

`tasks.coordination.send` and `reply` version 2.3.0, and `broadcast` version 2.2.0, accept an
optional ordered `attachmentIds` array with up to eight distinct IDs. These
must already be published file references from the source Task, created by a
local user sharing files in that Task. The first version accepts only files
inside both Tasks' authorized project roots, with the same principal on both
Tasks. It does not create a new file grant.

~~~json
{
  "sourceTaskId": "<sender-task-id>",
  "sourceSessionId": "<sender-mailbox-session>",
  "sourceAgentId": "<sender-agent-id>",
  "targetTaskId": "<recipient-task-id>",
  "content": "Please review the file that the local user already shared.",
  "attachmentIds": ["<published-attachment-uuid>"],
  "deliveryMode": "piggyback",
  "idempotencyKey": "<new-immutable-send-id>"
}
~~~

The message's structured `attachments` items retain the original source Task
ID, opaque attachment ID, name, display path, media type, size and modification
time. File bytes are not copied into the message. The receiver uses the
existing `tasks.attachments.read` or `tasks.attachments.read_image` with that
**source** `taskId` and `attachmentId`. The display path is not a grant.
The original principal, published-message and file-identity checks still
apply, as does the image reader's existing approval policy.

Draft references, unknown IDs, another Task's IDs, a different principal,
and an external `single-file` grant are rejected. A new AI-generated file
path cannot be converted into a grant by this input. If both participants
already have the required workspace authorization, they can describe a
workspace-relative path in the coordination text and use the existing
`files.read` / `files.read_image` tools under their normal policy. That is
a text path reference, not a published attachment.

A coordination reference is an immutable snapshot of the existing grant.
If the file moves, changes, is deleted, or the original Task's principal
changes, the existing attachment reader reports the failure instead of
disclosing another file. A previously sent coordination envelope can still
be replayed as its original immutable receipt; it does not renew the grant.

Attachment IDs participate in the canonical send/broadcast/reply request
hash, including their order. The same text with different IDs is not the same
request. Omitted and empty arrays preserve legacy hashes. A broadcast fails
atomically if any recipient is outside the allowed scope. Reply validation,
attachment persistence and parent acknowledgement share the original
transaction.

Attachment metadata counts against the normal mailbox and piggyback byte
budgets. An oversized item remains unread and queued for normal inbox
retrieval; the sideband does not inline image bytes or automatically perform
a file read. These remain advisory AI messages, separate from local operator
instructions and authorization.

For explicit local binding and delivery to an existing native conversation,
see [native conversation continuation](native-conversation-continuation.md).
That optional user-message path does not replace this coordination mailbox.
