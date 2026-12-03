# Native conversation continuation

This optional adapter lets the trusted local Sovereign controller deliver a new
**local user message** to an explicitly bound existing conversation. It reuses
the first-party Codex desktop app-tools interface and, when separately configured
and allowed, the existing AIWeb Gateway existing-chat command.

AI-to-AI coordination remains in [tasks.coordination.*](task-coordination.md).
Those messages are advisory. A coordination message, an MCP session identifier,
a conversation title, or an agent's request to reply is not authorization to
send a user-visible prompt to a native conversation.

## Local setup

Run this command from the intended local Codex executor after building the
project with its normal build workflow:

~~~powershell
node scripts/connect-codex-host.mjs
~~~

The command uses the executor's existing app-tools context, initializes the
installed first-party MCP adapter, and checks its catalog and the paired caller's
metadata with turns disabled. It does not read turn history or send a message. On success it writes the existing
per-user pairing format to:

~~~text
%LOCALAPPDATA%\Sovereign Code Runtime\codex-host.json
~~~

The file contains local routing metadata, not account tokens. Keep it outside
public source and release artifacts. The service reads this fixed file; a remote
tool cannot supply a pipe, controller identity, executable, or pairing path.

The desktop host and its first-party app-tools plugin must already be available.
The adapter does not install or launch the desktop app, start a Codex CLI daemon,
repair a stale pairing, or create a conversation. After a host change, reconnect
explicitly from the intended executor. A local Codex CLI thread is not a
ChatGPT Chat conversation. Run the setup from the original Codex conversation
whose continuation is intended; do not substitute another conversation ID.

## Native target eligibility

The installed host can redirect some same-host follow-ups from a native side
conversation to its fork. Its public metadata does not expose a reliable
side-conversation or ancestry proof. SO therefore checks routing eligibility
before offering a binding and again in the sending connection:

| Paired caller and requested target | Native continuation |
| --- | --- |
| The same verified Codex kind, thread and host | Supported after completed-turn preflight. |
| A Codex target on a different host, with the caller host explicitly recorded and verified | Supported after exact target and completed-turn preflight. |
| Another Codex thread on the caller's host | Unsupported with the current metadata; it could be redirected. |
| An exactly verified ChatGPT target reached through this Codex-executor pairing | Native sending is unsupported. It can be bound for explicitly enabled and configured AIWeb fallback. |

Unsafe same-host Codex targets are excluded from the bindable list and remain
`verified: false / routeSupported: false`. ChatGPT identity is a separate check:
`read_thread` with turns disabled must verify the exact kind, thread ID and null
host. Success returns `verified: true / routeSupported: false`; failure leaves
identity unverified. Neither outcome permits a native send.

ChatGPT discovery checks each candidate's metadata before returning it with
`nativeRouteSupported: false`. The local controller only offers these entries
when AIWeb is configured, and binding requires the user's explicit fallback
checkbox. A false identity verification can never create a fallback binding.
While the desktop is running, sending still returns
`definitelyNotSent / unsupported`, without invoking either transport's send operation. A returned
wrong-target receipt is an additional failure check, not the protection against
sending to a fork.

This first version stores one caller in the existing pairing file. Running the
pair command from another original conversation replaces that caller; previous
same-host bindings may consequently become unsupported. It does not rotate
callers automatically or store a per-target caller map. Multiple original
same-host conversations need a future explicit pairing-format extension.

The official proxy requires executor thread metadata, or its separate native
Local Work interaction mode. It exposes no conversation-free external mode.
SO preserves the legitimate caller metadata and does not construct an
interaction ID or omit a caller to bypass the host's protections.

## Provider contract

The gateway exports the adapter through `@sovereign/gateway/continuation`.
Construction is lazy and has no I/O or process side effects.

~~~typescript
import { createNativeConversationContinuationProvider } from "@sovereign/gateway/continuation";

const provider = createNativeConversationContinuationProvider();
// The trusted local UI lists each source independently:
const candidates = await provider.listTargets("codex", { limit: 20 });
~~~

A target is `{ kind: "chatgpt" | "codex", threadId, hostId: string | null }`.
Selection is explicit in trusted local UI. The returned title is display text,
not a matching rule. Codex targets require a concrete host returned by the
native API; the adapter does not guess the caller's default host. ChatGPT
targets have `hostId: null`, following the native API's local-desktop ChatGPT
route. A target cannot silently change source, thread, or host.

`inspectTarget(target)` returns the target, native availability, activity,
a `verified` identity flag, optional `routeSupported` and a bounded reason. Availability is
`ready`, `not-running`, `unpaired`, or `unknown`. Activity is `busy`,
`interrupted`, `idle`, or `unknown`. A Codex `notLoaded` state is eligible for
further verification, not evidence of completion by itself.

Inspection first uses `read_thread` with `includeTurns: false` and zero output
characters. Within each native connection, it then reads the latest bounded
turn/item summary twice with zero output characters. Both responses must name
the exact target and the same completed turn ID on a `newest_first` page, with
a native status of `idle` or Codex `notLoaded`. Missing, changing, busy or
interrupted summaries stop the send. The sending connection repeats this
preflight; the official host handles loading a valid unloaded Codex thread.

The official send schema has no expected-turn ID, compare-and-set guard, or
caller-selected queue mode. Its internal follow-up coordinator can choose a
start or steering path if activity changes after preflight. The two reads
reduce the race window but cannot make this an atomic idle-only operation.
An accepted receipt means transport acceptance; it does not guarantee a new
turn was created, that the model started, or that it completed the request.
The adapter never calls an interrupt operation.

`sendOnce(attempt, { signal? })` receives an immutable attempt identity:

- `attemptId`, `taskId`, and `userMessageId`;
- a positive `bindingGeneration`;
- the exact `target`, user `prompt`, and `allowAiwebFallback`.

It returns one of:

| Result | Meaning | Caller action |
| --- | --- | --- |
| `accepted` | The transport explicitly accepted the send to the verified target. | Persist the receipt; do not call this proof that the AI processed or completed the request. |
| `definitelyNotSent` | Validation, identity, availability, activity, or cancellation stopped the operation before sending. | Keep the user message and explain the reason. The durable dispatcher decides whether an explicit later attempt is permitted. |
| `unknown` | A send may have happened, but a verified result was not obtained. | Preserve its attempt/job correlation and reconcile it. Never automatically retry, choose another conversation, or switch transports. |

Accepted receipts contain the exact target, attempt ID, acceptance time, and
one of two evidence tags: `native-verified-target-tool-success` or
`aiweb-verified-job-manifest`. They contain no raw provider response.
Native acceptance requires the host's explicit `isError: false` and a parsed
receipt naming the exact requested thread, with no conflicting kind or host.
The installed first-party proxy always emits `isError: !result.success`; SO
does not treat an omitted flag or unstructured success text as acceptance.
Native sends retain the target's current model and reasoning settings.

## Optional AIWeb route

AIWeb requires an explicit exact model and trusted absolute workspace/state
paths. There is no default model in this adapter and no implicit fallback
configuration inherited from a phone relay.

~~~typescript
const provider = createNativeConversationContinuationProvider({
  aiweb: {
    workspaceRoot: localConfiguration.workspaceRoot,
    stateRoot: localConfiguration.continuationStateRoot,
    model: localConfiguration.exactModel,
  },
});
~~~

The Codex-executor pairing can verify an existing ChatGPT conversation through
the host's read-only metadata API. That permits an explicitly enabled fallback
binding when the local runtime configured AIWeb; it does not make the native
write route available. The local user first verifies and selects the original
ChatGPT conversation while the desktop is available. The binding can use AIWeb
only after a later presence check positively establishes that the desktop is
not running. No unknown, stale or unpaired state is treated as shutdown.

The transport route is available only when all of these conditions hold:

1. The Task already has an explicit ChatGPT binding with `hostId: null`.
2. That binding permits AIWeb fallback, and the local runtime configured it.
3. A valid existing native pairing is present.
4. The native desktop is positively observed as not running.

A missing pipe alone, a missing pairing, a failed probe, an inaccessible process,
or an ambiguous replacement host is not a not-running result. On Windows the
adapter checks the installed first-party package manifest and exact executable
paths, as well as the absence of app-tools pipes. It reads no process command
lines. Unsupported installations remain unknown.

The adapter calls the installed
`offloading-to-chatgpt-web/scripts/aiweb_gateway.py` launcher using
`conversation send --conversation-ref https://chatgpt.com/c/<bound-id>`.
It does not call the new-chat route. The immutable prompt file and stable job ID
reuse the existing CLI mechanism and prevent accidental resubmission of the
same attempt. Successful stdout must report the explicitly configured model,
and the fixed local job manifest must verify the same job and conversation URL.
Paths from stdout are never followed.

Once either transport invokes its send, any uncertain result stays unknown.
A native timeout or rejection cannot trigger an AIWeb send. The adapter never
reads browser cookies or account tokens and never creates a bridge service.

## Durable Task integration and boundaries

The provider is a transport adapter, not a second mailbox or durable queue.
The trusted local controller owns target selection, persistent binding
generations, owner/principal snapshots, atomic attempt claims, message retention,
and recovery of interrupted attempts. A binding must not be inferred from a
title, an MCP transport ID, or the controller thread used for pairing.

Only the active registered controller may dispatch. Standby/cutover candidates,
detached owners, stopped services, and shutdown paths must not send. A new
binding or claim does not authorize publication, installation, activation,
rollback, deletion, or restarting another service.

`tasks.events.wait` and collaboration piggyback are separate receiving paths:
they help an AI process that is still running or waiting in a tool call. They
do not launch a stopped AI or identify a native conversation. Native continuation
requires the explicit local target binding described here.

## Validation scope

The isolated provider tests use temporary local state and synthetic transports.
They cover exact source/thread/host identity, unloaded completed threads,
repeated latest-turn verification, pre-send redirect rejection, supported
cross-host routes, read-only ChatGPT identity verification and conditional fallback,
cancellation, the positive not-running fallback condition, unknown outcomes,
receipt validation, immutable AIWeb jobs, and fixed pairing paths.

Read-only development checks confirmed the installed first-party tool catalog,
metadata-only Codex target shape, and relevant host implementation. In the
reviewed Codex desktop package 26.1120.6357.0, `sendFollowUpMessage` resumes the
thread and delegates to `sendPreparedMessage`; the public send tool provides
no atomic expected-turn option. The host's exact routing conditions and the
proxy's explicit success flag informed the conservative gates above. Those checks did not send a message,
read message content, change a live pairing, or prove end-to-end delivery to a
real model. A successful build or fixture test is not a live-send acceptance.


## Inspecting existing work from an AI client

Use the same local MCP connection documented in
[desktop AI connections](desktop-ai-connections.md). For example, the MCP
`tools/call` request for recent immutable write receipts is:

~~~json
{
  "name": "system.audit_receipts",
  "arguments": { "limit": 100 }
}
~~~

The limit is 1–1000. This requires `system.read` and returns the current
runtime's audit records, including tool/operation, principal, time, outcome,
and, where recorded, the workspace path and before/after file hashes.
It is not a complete history of all read-only tool calls and has no Task or
session filter.

Use `runs.list` / `runs.get` for background command results, and
`git.status` / `git.diff` / `git.summary` for the connected workspace's current
Git state. `workspace.context` and `workspace.snapshot` supply bounded project
orientation. `tasks.get` carries the latest activity label/time and Task
progress, not a full tool-event timeline. These are existing capabilities;
no GUI clicking or additional service is necessary.

Source changes and a successful build do not update an already running SO
instance. After a controlled service update, refresh the MCP tool catalog
before using newly added optional fields or attachment readers.


### Local controller binding and retries

The desktop protocol exposes `tasks.continuation.read`, `targets`, `bind`,
`unbind` and `retry` as local controller methods. They are not MCP tools.
Binding requires an explicitly selected source/thread/host and native identity
verification; a busy but verified target can be bound without interrupting it.
A verified ChatGPT identity with `nativeRouteSupported: false` additionally
requires a configured AIWeb transport and an explicitly selected fallback
checkbox. Other unsupported routes cannot be bound.

Only new local user-message rows created after the binding are eligible.
Binding does not replay older conversation history. The controller persists the
binding generation and owner snapshot before claiming a send. A claimed attempt
left without a result becomes unknown on recovery. Neither claimed nor unknown
attempts can be automatically or manually replayed.

Busy or unavailable preflight results allow at most six checks, with delays
of 1, 3, 10, 30 and 60 seconds before the remaining checks. After that, or for
other definitely-not-sent states, a local retry action is needed. An accepted
transport receipt does not acknowledge the local user's message as read by
the AI; normal human-inbox acknowledgement remains separate.

The normal registered runtime host reads the new trusted local environment
setting `SOVEREIGN_CONTINUATION_AIWEB_MODEL` for the exact AIWeb model.
When it is unset, fallback is not configured and
`aiwebFallbackConfigured` is false. The binding's fallback checkbox cannot
make an unconfigured transport available. A configured model still requires
the explicit ChatGPT binding, local fallback choice and positive native
not-running check described above. This setting belongs to the normal local
launch environment; it is not a remotely supplied tool argument.
