# Product context

Sovereign Code Runtime is a local desktop control surface for connecting AI clients to a permission-governed runtime. Operators use it to check connections, find current work, read task conversations, respond to requests, and inspect execution evidence.

## Users and operating conditions

The primary user is an operator working alongside an AI agent in an ordinary desktop window. The interface must work in English and Chinese, light and dark themes, and common 1040–1360 px window widths. Familiar controls, truthful status, and quick access take priority over decoration.

## Product commitments

- The workbench (internal `full` mode) has four main destinations: Overview & Connections, Tasks, Approvals & Audit, and Settings. Terminal, Python, Browser, Desktop Control, and Workflows remain reachable in a collapsed developer section.
- The companion window (internal `simple` mode) is compact and shares the workbench's connection state, task state and message semantics. Its task picker keeps the current task title visible and provides access to active work and requests needing the operator.
- Task conversations support readable agent text and local file references. A file reference retains the original location; it does not copy the file body into the task. Clipboard image pixels require an explicit save to a new local image before they can be referenced. Attachment sends require the versioned host capability and stay blocked when that capability is unavailable.
- Runs belong to Tasks; audit belongs to Approvals & Audit. The interface must not imply automatic planning, run retries, task cancellation, or a mobile native attachment feature that has not been implemented.
- A stored task status and an agent's current presence are different facts. Recently active unfinished work and online execution remain easy to find. A delayed heartbeat alone does not hide a recent unfinished task, and online presence does not relabel queued or planning work as running.
- The primary workflow is following one to five active Agents. The home view prioritizes their task titles, actual latest assistant reports, original report authors and times, and real step lists. The current owner remains a separate fact from the report author. Older work is summarized behind an explicit browse or organize action; normal connection and workspace state stays compact.
- The task browser opens with a 72-hour recent view. All and locally collapsed tasks remain explicitly available. A task with no real business activity for more than seven days is presented as inactive without rewriting its stored workflow status.
- The current conversation stays selected while lists refresh. Local task organization offers collapse and restore without changing task status, ownership, messages or acknowledgements. All tasks and locally collapsed tasks remain reachable.
- File access stays within explicit authority. A file selected outside the workspace grants access to that single file for the selected task and principal, never to its parent folder. A moved, deleted, changed or unauthorized reference has visible feedback; its sent history stays intact.
- Settings retain draft/save boundaries, permission scope, guarded operations, and clear recovery feedback. Navigation never silently changes an execution workspace.
- Figma is the editable design authority. Update the relevant design before UI implementation; keep private design bindings and personal data out of the public repository.
- Use the existing shared React 19/TypeScript renderer and Electron/Tauri transports. Preserve keyboard access, focus, localization, reduced motion, and independent approval-window behavior.

## Delivery quality

Every apparent entry point must have observable feedback and a valid destination. Validate core pointer and keyboard flows in an isolated Windows Tauri/WebView2 instance. Use isolated services for ordinary development. An explicitly authorized live update uses a staged package, a verified rollback and a controlled restart with a post-switch health check. Temporary validation captures and generated test profiles are removed after verification.

## v0.1.8 implementation and acceptance boundary

The current source includes local-reference drafts, explicit native choose/paste entry points, attachment-only messages, host capability checks, saved reference items and immutable send identities. Drafts and in-flight locks are shared across desktop routes and workbench/companion modes in memory; this does not promise draft recovery after a process restart. Saving a reference or checking its availability does not prove its contents were read or acknowledged by the Agent.

The source also includes explicit same-text sending to one to five selected tasks. Each target receives a frozen request identity and its own result. Successful targets cannot be retried; an uncertain result requires a fresh explicit review before any retry. Batch text never inherits an individual task's draft or file references. Closing the result view or navigating does not resend or clear uncertainty. The batch uses the host's versioned request ledger and does not silently downgrade to an older non-idempotent send.

Editable design, component tests and focused domain tests do not constitute native acceptance. This workstream still requires the complete Windows WebView2 `core` and `startup-failure` suites and real file clipboard, image-save, authorization, retention and MCP delivery checks before release. The mobile catalog remains design-only.
