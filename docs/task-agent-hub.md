# Task and Agent Hub

Sovereign separates **user-level work** from the lower-level activity stream. The Tasks surface answers four operator questions directly:

1. Which project owns this work?
2. Which Agent is responsible, and when did it last check in?
3. What is the current step and reported progress?
4. Can the operator send a task-scoped instruction without guessing whether the Agent is still connected?

## Project and task model

A project is bound to the authorized workspace itself or a descendant path. The local registry supports at most 50 projects, 200 unarchived tasks per project and 500 unarchived tasks overall. Completed, failed and cancelled tasks keep their records and count toward these working limits until explicitly archived. Archived history does not consume these task slots. Task list pages contain at most 100 tasks; continue through `nextOffset` to retrieve the remaining tasks. The desktop groups and sorts tasks by status, while keeping project, task, Agent, step, progress and conversation metadata separate from raw tool arguments and output.

Task categories are intentionally small and stable:

```text
development
testing
build and release
research
maintenance
automation
other
```

Task states are:

```text
queued
planning
running
waiting-user
blocked
succeeded
failed
cancelled
```

`queued`, `planning` and `running` are active states. `waiting-user`, `blocked` and `failed` require attention. A running task whose heartbeat becomes stale or offline also raises project attention.

## Agent registration and heartbeat

Task reads (`tasks.list`, `tasks.get`, `tasks.inbox`, and `tasks.messages.list`) span all projects owned by the calling principal, regardless of the connection's current workspace. A task's project directory organizes its work; it does not grant execution access or restrict these metadata queries. Task metadata mutations check principal scope and the current owner, independently of the selected execution workspace. File and command tools still require their own explicit workspace authorization. An owner-approved contributor can read and speak only in the exact Task covered by its live authenticated session grant; it gains neither project-wide visibility nor Task ownership. See [Task participants](task-participants.md).

The participant grant binds the authenticated principal and the Gateway-resolved logical session epoch. That logical identity may continue across physical HTTP transports. It is not authentication of the originating native Chat, and it does not isolate a malicious SDK holder who can use the same Bearer credential and logical session identity. A verified request receipt establishes the owner's basis for approval; it does not prove the native Chat source of every subsequent tool call.

For a child created through the current ChatGPT `conversations.create` route, the optional participant intent records the existing Task, owner and ownership epoch, child Agent identity and assignment in the original stable creation job. Creation grants no membership. The child submits a real `tasks.participants.request`; the owner reads that request's receipt from the verified native child conversation, compares the exact request ID and revision with the Task's pending requests, and approves it through `tasks.participants.manage`. Names and job URLs identify candidates only. Several pending requests may share an Agent name or ID; approval permits only one active identity. Inspection always reports native-to-session binding as unverified, and a changed ownership epoch invalidates the original creation intent. Existing authenticated Codex or Claude sessions, and Gemini conversations delegated through AIWeb, use the same request-and-approval protocol; the SO creation route itself currently creates ChatGPT conversations.

Task MCP reads use a separate projection from the full desktop snapshot. `tasks.list` defaults to task ID, title, status and update time, grouped only by project ID and name. `detail: "summary"` adds complete summary/current-step fields; `detail: "full"` explicitly requests the existing compact Agent/progress/report fields and project root. Use `tasks.get` with a chosen `messageLimit`, or `tasks.messages.list`, only after selecting a task. The desktop's richer snapshot and 640 KiB control-plane bound are unchanged.

### Server-side search and continuation

`query` splits on whitespace into at most eight literal terms. Every term must occur somewhere in that task's title, summary or retained message history; terms can match different fields or messages. Matching is ASCII case-insensitive and otherwise literal, including Chinese text and SQL wildcard characters. Each returned match includes a short, explicitly marked evidence excerpt, plus the message sequence when it comes from history. Search does not return unrelated task bodies or project metadata. `projectId`, `status`, `archiveFilter` and inclusive ISO `updatedAfter`/`updatedBefore` filters are applied in SQL, including before counts are computed. The compatible default is `archiveFilter: "unarchived"`; use `archiveFilter: "all"` to search archived retained history too.

Existing `offset`/`limit` calls preserve activity ordering and return `nextOffset`. For a stable full traversal, start with `cursor: "start"` and follow `nextCursor` until null; a continuation can carry only that cursor and a different limit/budget. Cursor mode explicitly reports `order: "created-desc"`, ordered by immutable creation time and task ID. Its owner-scoped insertion watermark excludes tasks created later, including within the same timestamp. The cursor binds the original search filters and detail level to the authenticated principal; it is a continuation value, not an authorization token. Permissions are checked on every query. This is not a cross-request database snapshot: later status/text/archive/ownership edits affect subsequent matches. Begin a new search to include newly created tasks. Task rows are retained by organization rather than deleted or VACUUMed during a traversal.

### Complete-response budgets

`maxBytes` defaults to 32,768 and `maxEstimatedTokens` to 8,000. Both limits apply; the token figure is the explicit heuristic `ceil(UTF-8 JSON bytes / 3)`, not a tokenizer measurement. The budget counts the complete MCP `CallToolResult` JSON: pretty text, the structured copy, JSON escaping, budget metadata and any operator/coordination notices. Transport HTTP/JSON-RPC framing is outside that count. The primary list uses at most half of the requested budget so the same response can retain pending-message notices; Gateway measures the final assembled response against the full limit. Supported inputs start at 8,192 bytes and 3,072 estimated tokens.

Pages stop only between complete task records. They retain a usable continuation; requested summary fields are not cut to make them fit. A first record that cannot fit produces an explicit error with its measured requirement and guidance to request less detail or a larger budget, rather than an empty repeating page. No-match pages have empty projects, zero matched counts and no continuation.

Automatic notices are still scoped to the exact live Task/session. An operator message that does not fit is left unacknowledged, with a minimal pending notice and a precise `tasks.messages.list` continuation for that Task. A zero-message notice does not say its body was delivered or request an ACK. Coordination receipts advance inside the existing transaction only for the complete messages included in the final response; excluded messages stay pending. Ordinary tools and explicit global inbox reads keep their existing contracts. Clients that cached the old MCP input schema need tool discovery refreshed before they can send the new optional parameters.

Connected Agents receive the following MCP tools:

```text
tasks.list
tasks.get
tasks.create
tasks.update
tasks.heartbeat
tasks.messages.list
tasks.message.send
```

Use one task for one user goal. Continue the existing Task ID for small fixes, checks, builds and follow-up steps within that goal; update its bounded step plan instead of creating a task for each operation. Reconnect with the same idempotency key. A genuinely independent goal can have its own task; similar titles alone do not establish that two tasks are the same.

An Agent should create or claim a task before substantial work, publish a bounded step plan, and call `tasks.heartbeat` while it is active. The heartbeat can update status, current step, progress and Agent identity in one call. It also returns queued user messages after the Agent's acknowledged message cursor.

Presence is derived locally from the last heartbeat:

```text
online   <= 45 seconds
stale    > 45 seconds and <= 5 minutes
offline  > 5 minutes
unknown  no heartbeat yet
```

When the Runtime Host disconnects, active Agent tasks are moved to `blocked` with a local system message rather than remaining green indefinitely.

## Task conversation

Opening a task shows a dedicated conversation pane. User messages are stored in the local task database and remain queued until the owning Agent reads them through heartbeat or message-list calls. The Agent advances an acknowledgement cursor; user messages at or below that sequence are marked acknowledged.

The conversation is task-scoped. It is intended for status questions, priority changes and additional instructions. All saved messages are retained: neither a per-Task message count nor a global cross-Task count evicts history. The migration removes the old count-based pruning triggers without deleting messages. Reads remain paginated, and individual messages remain limited to 8,000 characters. A page-size or response-byte bound limits one response, never the amount of history stored.
Desktop task detail returns the newest byte-bounded conversation window and marks it with `messagesTruncated` when older retained history exists. Agent message listing and heartbeat delivery are also byte-bounded; callers continue from the last returned sequence and acknowledge only messages actually received. These bounds keep both MCP serialization and the Runtime Host control protocol below their transport envelopes.

### Selecting one Agent's recent messages

`tasks.messages.list` version 2.1.0 accepts an optional exact `authorAgentId` and `latest: true`. For example:

```json
{
  "taskId": "the-existing-task-id",
  "authorAgentId": "the-contributor-agent-id",
  "latest": true,
  "limit": 10
}
```

This selects the newest ten messages signed by that Agent within the caller's authorized Task history. Each returned page remains in chronological order. Continue with `nextCursor` to read older matching messages, keeping the same Task and selection. The opaque cursor binds its author and ordering; changing or dropping that selection rejects the continuation. New messages inserted after the first page do not shift its older-page anchor.

The response is the existing versioned message-page envelope, not a bare array. Its optional `selection` echoes the applied filter, while history counts describe all authorized source history rather than only the selected author. Byte limits may return fewer messages than requested; follow the cursor to continue. Merged history preserves each message's original source Task, ID, sequence and attachments.

Selection performs no acknowledgement and grants no additional access. User and system messages have no Agent author and do not match an `authorAgentId`. Revocation, owner changes and expired sessions are checked again on every page. Existing unfiltered pagination stays compatible; `afterSequence` cannot be combined with a selection or an opaque cursor.

## Task organization and history

The existing **Organize** entry distinguishes three operations:

- **Local collapse** changes only this device's list. It does not free task capacity.
- **Archive** removes an ended task from the working list and frees its slot while preserving its original ID and retained history.
- **Restore** returns an archived task to the working list in its original lifecycle state and consumes a slot again. It does not resume execution, acquire a lease, acknowledge messages or reactivate an authorization.

Archive preview covers the selected project's complete unarchived set, not merely the rows already loaded by the renderer. It explains why each task can be archived or must remain. Tasks with pending operator or coordination messages, a live session lease, active continuation or actual work remain protected. Automatic inferred activity buckets are not archive/link candidates: they are reused by their stable inference key.

The trusted workbench applies an explicitly listed set of Task IDs and preview revisions. It rechecks eligibility and capacity in one transaction; a changed or ineligible task rejects the whole batch so the operator can refresh the preview. These are native operator actions, not new MCP write tools, and they do not relax Agent ownership checks.

A duplicate link relates one explicitly selected source to a Task in the same project and principal scope. A confirmed merge additionally archives the source and presents its original conversation in the main Task's chronological history. These are separate choices in the organization preview. Both preserve the source Task, owner, original message IDs, sequences, acknowledgement state and attachments; the read relationship supplies merged context without rewriting source records. Restoring the source removes that relationship without restarting its work, and invalidates continuations that depended on it. The UI does not infer duplicates from a title.

Archive and duplicate relations are organization fields (`archivedAt` and `mergedIntoTaskId`), not new lifecycle statuses. New messages and lifecycle mutations to an archived task are rejected with a restore instruction. Idempotent lookup keeps the original task identity rather than silently creating a replacement. The global operator inbox does not hide a pending instruction because of an organization flag.

Task workspace/list reads accept `archiveFilter`: `unarchived` (default), `archived`, or `all`. History uses bounded SQL pages and is not cut off at the 200/500 working limits. Direct task/detail and message reads retain their original Task IDs and use bounded response pages; saved history has no count-based eviction budget.

## Automatic inference

If meaningful external tool activity arrives without an active explicit task, Sovereign creates or reuses one inferred task for that principal and project. Inferred tasks are visually labelled and complete automatically when their associated activity set reaches zero. Task-management tools and passive polling calls are excluded so they cannot recursively create tasks or clutter Recent activity.

An explicit Agent task takes precedence over inferred activity on the Home and status surfaces. Underlying runs and direct tool calls remain available in Recent activity and Task History, but they do not inflate the user-level task count.

## Storage and boundaries

The task registry is stored in `tasks.sqlite` under the Runtime Host user-data directory. It uses WAL mode, foreign keys, bounded reads and explicit working-capacity limits. Agent-created project roots must be existing directories that canonically resolve to the exact authorized workspace or a descendant; parent escapes, files, missing paths and escaping junctions or symlinks are rejected. Idempotency keys and default Agent-facing Task reads are scoped to the Agent principal. A different principal can inspect and post only through an explicitly approved participant grant for that exact Task and authenticated session. That grant cannot update the owner, claim the Task or impersonate another Agent.

The task lifecycle contains summaries and safe metadata only. It does not copy raw command text, typed text, file contents, tool inputs, secrets or output into task records automatically. The normal run and audit stores remain authoritative for low-level execution history.
